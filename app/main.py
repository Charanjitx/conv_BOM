import asyncio
import csv
import hmac
import io
import json
import logging
import os
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Literal
from uuid import UUID, uuid4

import asyncpg
from fastapi import Depends, FastAPI, File, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, Response
from langchain_openai import ChatOpenAI, OpenAIEmbeddings
from pydantic import BaseModel, Field

from .inventory import router as inventory_router
from .pipeline import Extraction, SUPPORTED, extract_demo, extract_live, read_chunks, validate_rows, vector_literal

ROOT = Path(__file__).parent
LOG = logging.getLogger(__name__)


async def work(pool, embeddings, model, profile, processing_timeout):
    while True:
        try:
            async with pool.acquire() as connection, connection.transaction():
                job = await connection.fetchrow(
                    "SELECT * FROM documents WHERE status='queued' ORDER BY created_at,id LIMIT 1 FOR UPDATE SKIP LOCKED"
                )
                if job:
                    try:
                        async with connection.transaction(), asyncio.timeout(processing_timeout):
                            chunks = await asyncio.to_thread(read_chunks, job["filename"], job["content"])
                            if model is None:
                                candidates = extract_demo(chunks)
                            else:
                                candidates = await extract_live(connection, job["id"], chunks, embeddings, model, profile)
                            rows, rejected = validate_rows(candidates, chunks)
                            result = json.dumps({"rows": rows, "rejected": rejected, "chunks": len(chunks)})
                            await connection.execute(
                                "UPDATE documents SET status='complete',result=$2::jsonb WHERE id=$1", job["id"], result
                            )
                    except Exception as exc:
                        LOG.exception("Document processing failed for %s", job["id"])
                        message = str(exc) if isinstance(exc, ValueError) else "Processing failed. Check server logs and retry."
                        await connection.execute(
                            "UPDATE documents SET status='failed',error=$2 WHERE id=$1", job["id"], message[:240]
                        )
            if not job:
                await asyncio.sleep(0.5)
        except Exception:
            LOG.exception("Batch worker could not reach the queue")
            await asyncio.sleep(2)


@asynccontextmanager
async def lifespan(app):
    key = os.getenv("OPENAI_API_KEY", "").strip()
    local_url = os.getenv("OLLAMA_OPENAI_URL", "").strip() if not key else ""
    app.state.mode = "live" if key else "local" if local_url else "demo"
    app.state.token = os.getenv("ESTIMATOR_TOKEN", "")
    app.state.pool = await asyncpg.create_pool(os.environ["DATABASE_URL"], min_size=1, max_size=6)
    worker = None
    try:
        async with app.state.pool.acquire() as connection:
            async with connection.transaction():
                await connection.execute("SELECT pg_advisory_xact_lock(7364801)")
                await connection.execute((ROOT / "schema.sql").read_text())
        embeddings = model = None
        profile = "none"
        if key or local_url:
            embed_model = os.getenv("OLLAMA_EMBED_MODEL", "nomic-embed-text") if local_url else "text-embedding-3-small"
            chat_model = os.getenv("OLLAMA_CHAT_MODEL", "qwen2.5:3b") if local_url else os.getenv("OPENAI_MODEL", "gpt-4o-mini")
            provider = {"base_url": local_url, "api_key": "ollama"} if local_url else {}
            embed_options = {"check_embedding_ctx_length": False, "model_kwargs": {"encoding_format": "float"}} if local_url else {}
            embeddings = OpenAIEmbeddings(model=embed_model, timeout=60 if local_url else 25, max_retries=1, **provider, **embed_options)
            model = ChatOpenAI(
                model=chat_model, timeout=120 if local_url else 40, max_retries=1, **provider,
            ).with_structured_output(Extraction, method="json_schema", strict=True)
            profile = f"ollama:{embed_model}" if local_url else f"openai:{embed_model}"
        app.state.embeddings = embeddings
        app.state.embedding_profile = profile
        worker = asyncio.create_task(work(app.state.pool, embeddings, model, profile, 600 if local_url else 180))
        yield
    finally:
        if worker:
            worker.cancel()
            await asyncio.gather(worker, return_exceptions=True)
        await app.state.pool.close()


app = FastAPI(title="Intelligent Estimator & Automated BOM", lifespan=lifespan)


async def authorize(request: Request):
    token = request.app.state.token
    supplied = request.headers.get("authorization", "").encode()
    if token and not hmac.compare_digest(supplied, f"Bearer {token}".encode()):
        raise HTTPException(401, "Enter the workspace access token.")


app.include_router(inventory_router, dependencies=[Depends(authorize)])


@app.get("/", include_in_schema=False)
async def dashboard():
    return FileResponse(ROOT / "static" / "dashboard.html")


@app.get("/api/info", dependencies=[Depends(authorize)])
async def info():
    return {"mode": app.state.mode}


@app.post("/api/batches", status_code=202, dependencies=[Depends(authorize)])
async def create_batch(files: list[UploadFile] = File(...)):
    if not 1 <= len(files) <= 10:
        raise HTTPException(400, "Upload between 1 and 10 documents.")
    batch_id = uuid4()
    values = []
    for file in files:
        name = Path((file.filename or "").replace(chr(92), "/")).name
        if Path(name).suffix.lower() not in SUPPORTED or len(name) > 255:
            raise HTTPException(400, f"Unsupported filename: {name[:100]}")
        content = await file.read(8_000_001)
        if not 0 < len(content) <= 8_000_000:
            raise HTTPException(400, f"{name} must be between 1 byte and 8 MB.")
        values.append((uuid4(), batch_id, name, content))
    await app.state.pool.executemany(
        "INSERT INTO documents(id,batch_id,filename,content) VALUES($1,$2,$3,$4)", values
    )
    return {"id": batch_id}


@app.get("/api/batches", dependencies=[Depends(authorize)])
async def list_batches():
    records = await app.state.pool.fetch("""
        WITH recent AS (
            SELECT batch_id, min(created_at) AS created_at
            FROM documents GROUP BY batch_id ORDER BY created_at DESC, batch_id DESC LIMIT 100
        )
        SELECT r.batch_id AS id, r.created_at, count(*) AS total,
            count(*) FILTER (WHERE d.status='complete') AS complete,
            count(*) FILTER (WHERE d.status='failed') AS failed,
            min(d.filename) AS first_filename
        FROM recent r JOIN documents d USING(batch_id)
        GROUP BY r.batch_id, r.created_at ORDER BY r.created_at DESC, r.batch_id DESC
    """)
    return [dict(record) for record in records]


async def get_batch(id: UUID):
    records = await app.state.pool.fetch("""
        SELECT d.id,d.filename,d.status,d.error,d.result,
            coalesce((SELECT jsonb_object_agg(r.row_index, jsonb_build_object('decision',r.decision,'note',r.note))
                      FROM bom_reviews r WHERE r.document_id=d.id), '{}'::jsonb) AS reviews
        FROM documents d WHERE d.batch_id=$1 ORDER BY d.filename,d.id
    """, id)
    if not records:
        raise HTTPException(404, "Batch not found.")
    return [
        dict(record, result=json.loads(record["result"]) if record["result"] else None,
             reviews=json.loads(record["reviews"]))
        for record in records
    ]


class Review(BaseModel):
    decision: Literal["pending", "approved", "excluded"]
    note: str = Field(default="", max_length=500)


@app.put("/api/documents/{id}/rows/{row_index}/review", dependencies=[Depends(authorize)])
async def review_row(id: UUID, row_index: int, review: Review):
    if not 0 <= row_index <= 100_000:
        raise HTTPException(404, "BOM row not found.")
    note = review.note.strip()
    changed = await app.state.pool.execute("""
        INSERT INTO bom_reviews(document_id, row_index, decision, note)
        SELECT id, $2, $3, $4 FROM documents
        WHERE id=$1 AND status='complete' AND jsonb_array_length(result->'rows') > $2
        ON CONFLICT (document_id,row_index) DO UPDATE
        SET decision=excluded.decision,note=excluded.note,updated_at=now()
    """, id, row_index, review.decision, note)
    if changed == "INSERT 0 0":
        raise HTTPException(404, "BOM row not found.")
    return {"decision": review.decision, "note": note}


@app.get("/api/batches/{id}", dependencies=[Depends(authorize)])
async def batch_detail(id: UUID):
    return {"id": id, "documents": await get_batch(id)}


@app.post("/api/documents/{id}/retry", status_code=202, dependencies=[Depends(authorize)])
async def retry(id: UUID):
    status = await app.state.pool.execute(
        "UPDATE documents SET status='queued',error=NULL WHERE id=$1 AND status='failed'", id
    )
    if status == "UPDATE 0":
        raise HTTPException(409, "Only failed documents can be retried.")
    return {"status": "queued"}


class Search(BaseModel):
    query: str = Field(min_length=1, max_length=500)


@app.post("/api/batches/{id}/search", dependencies=[Depends(authorize)])
async def search(id: UUID, request: Search):
    await get_batch(id)
    if app.state.embeddings:
        vector = await app.state.embeddings.aembed_query(request.query)
        records = await app.state.pool.fetch(
            """SELECT d.filename,c.location,c.body FROM chunks c JOIN documents d ON d.id=c.document_id
            WHERE d.batch_id=$1 AND c.embedding_profile=$3 ORDER BY c.embedding <=> $2::text::vector LIMIT 6""",
            id, vector_literal(vector), app.state.embedding_profile,
        )
        if records:
            return [dict(record) for record in records]
    documents = await get_batch(id)
    return [
        {"filename": doc["filename"], "location": row["location"], "body": row["quote"]}
        for doc in documents if doc["result"] for row in doc["result"]["rows"]
        if request.query.casefold() in row["quote"].casefold()
    ][:6]


def safe_cell(value):
    if isinstance(value, str) and value.lstrip().startswith(("=", "+", "-", "@")):
        return "'" + value
    return value


@app.get("/api/batches/{id}/bom.csv", dependencies=[Depends(authorize)])
async def export(id: UUID):
    documents = await get_batch(id)
    output = io.StringIO()
    writer = csv.writer(output)
    fields = ("item", "quantity", "unit", "rate", "currency", "amount", "location", "quote")
    writer.writerow(("document", *fields))
    for doc in documents:
        if doc["result"]:
            for row in doc["result"]["rows"]:
                writer.writerow([safe_cell(v) for v in [doc["filename"], *(row[f] for f in fields)]])
    return Response(output.getvalue(), media_type="text/csv", headers={"Content-Disposition": "attachment; filename=bom.csv"})
