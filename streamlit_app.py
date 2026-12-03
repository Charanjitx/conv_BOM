"""Host the shared AED estimator dashboard on Streamlit Community Cloud."""
import base64
import re
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from pathlib import Path
from uuid import uuid4

import streamlit as st
from fastapi.encoders import jsonable_encoder
from pydantic import ValidationError
from streamlit.components.v1 import declare_component

from app.inventory import Item, Movement, Need, Quote, output, recommendation
from app.main import Review
from app.pipeline import SUPPORTED, extract_demo, read_chunks, validate_rows

ROOT = Path(__file__).resolve().parent
dashboard = declare_component("estimator_workspace", path=str(ROOT / "streamlit_ui"))
ID = r"[0-9a-f-]{36}"


class RequestError(ValueError):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def extract_document(document):
    try:
        chunks = read_chunks(document["filename"], document["content"])
        rows, rejected = validate_rows(extract_demo(chunks), chunks)
        if not rows:
            raise ValueError("No structured BOQ rows found. Use a supported table format such as Item | Quantity | Unit | AED 85.")
        document.update(status="complete", error=None, chunks=chunks,
                        result={"rows": rows, "chunks": len(chunks), "rejected": rejected})
    except (ValueError, UnicodeError) as exc:
        document.update(status="failed", error=str(exc), result=None)
    except Exception:
        document.update(status="failed", error="Unable to read this document.", result=None)


def session_batch(stores, files):
    if not isinstance(files, list) or not 1 <= len(files) <= 10:
        raise RequestError("Choose between one and ten documents.")
    documents = []
    for file in files:
        name = Path(file["name"]).name
        encoded = file["data"]
        if len(encoded) > 10_666_668 or Path(name).suffix.lower() not in SUPPORTED:
            raise RequestError("Each document must be a supported file up to 8 MB.")
        content = base64.b64decode(encoded, validate=True)
        if not 0 < len(content) <= 8_000_000:
            raise RequestError("Each document must be a supported file up to 8 MB.")
        document = {"id": str(uuid4()), "filename": name, "content": content, "reviews": {}}
        extract_document(document)
        if document["status"] == "complete":
            document.pop("content")
        documents.append(document)
    id = str(uuid4())
    stores[id] = {"id": id, "created_at": datetime.now(UTC).isoformat(), "documents": documents}
    while len(stores) > 5:
        del stores[next(iter(stores))]
    return {"id": id}


def batch_request(stores, method, path, body):
    if path == "/batches":
        if method == "POST":
            return session_batch(stores, body)
        return [
            {"id": batch["id"], "created_at": batch["created_at"], "total": len(batch["documents"]),
             "complete": sum(doc["status"] == "complete" for doc in batch["documents"]),
             "failed": sum(doc["status"] == "failed" for doc in batch["documents"]),
             "first_filename": batch["documents"][0]["filename"]}
            for batch in reversed(stores.values())
        ]
    if match := re.fullmatch(rf"/batches/({ID})(/search)?", path):
        batch = stores.get(match[1])
        if not batch:
            raise RequestError("Batch not found.", 404)
        if match[2]:
            term = str(body["query"]).strip().casefold()
            return [{"filename": doc["filename"], "location": chunk["location"], "body": chunk["body"]}
                    for doc in batch["documents"] for chunk in doc.get("chunks", [])
                    if term and term in chunk["body"].casefold()][:6]
        return {"id": batch["id"], "documents": [
            {key: value for key, value in doc.items() if key not in {"content", "chunks"}}
            for doc in batch["documents"]]}
    if match := re.fullmatch(rf"/documents/({ID})/(?:rows/([0-9]+)/review|retry)", path):
        doc = next((doc for batch in stores.values() for doc in batch["documents"] if doc["id"] == match[1]), None)
        if not doc:
            raise RequestError("Document not found.", 404)
        if match[2] is None and method == "POST":
            if doc["status"] != "failed":
                raise RequestError("Only failed documents can be retried.", 409)
            extract_document(doc)
            if doc["status"] == "complete":
                doc.pop("content")
            return {"status": doc["status"]}
        if match[2] is not None and method == "PUT":
            if not doc["result"] or int(match[2]) >= len(doc["result"]["rows"]):
                raise RequestError("BOM row not found.", 404)
            review = Review.model_validate(body)
            record = {"decision": review.decision, "note": review.note.strip()}
            doc["reviews"][match[2]] = record
            return record
    raise RequestError("Endpoint unavailable.", 404)


def seed(items):
    today = date.today()
    for sku, name, unit, count, floor, target, lead, base, current in (
        ("DEMO-AED-DUCT", "GI rectangular duct", "m²", 55, 20, 100, 12, 85, 77),
        ("DEMO-AED-LED", "LED panel light", "pcs", 80, 20, 100, 7, 120, 128),
    ):
        if any(item["sku"] == sku for item in items.values()):
            continue
        id = str(uuid4())
        items[id] = {"id": id, "sku": sku, "name": name, "unit": unit, "currency": "AED",
                     "on_hand": Decimal(count), "reorder_point": Decimal(floor),
                     "target_level": Decimal(target), "lead_days": lead, "movements": [], "quotes": [
                        {"id": str(uuid4()), "supplier": "Sample supplier", "unit_price": Decimal(price),
                         "quoted_on": today - timedelta(days=age),
                         "valid_until": today + timedelta(days=-1 if age else 7)}
                        for age, price in [(21, base - 1), (14, base), (7, base + 1), (0, current)]
                     ]}


def public_item(item):
    return output({key: value for key, value in item.items() if key not in {"movements", "quotes", "movement_ids"}})


def inventory_request(items, method, path, body):
    if path == "/inventory/sample" and method == "POST":
        seed(items)
        return {"loaded": True}
    if path == "/inventory/items":
        if method == "GET":
            return [public_item(item) for item in items.values()]
        if method == "POST":
            value = Item.model_validate(body).model_dump()
            if any(item["sku"] == value["sku"] for item in items.values()):
                raise RequestError("This SKU already exists.", 409)
            id = str(uuid4())
            items[id] = item = {"id": id, **value, "on_hand": Decimal(0), "quotes": [], "movements": []}
            return public_item(item)
    if match := re.fullmatch(rf"/inventory/items/({ID})(?:/(movements|quotes|plan))?", path):
        item = items.get(match[1])
        if item is None:
            raise RequestError("SKU not found.", 404)
        if match[2] is None and method == "PUT":
            value = Item.model_validate(body).model_dump()
            if any(item[key] != value[key] for key in ("sku", "unit", "currency")):
                raise RequestError("The SKU, unit, and currency are fixed for existing stock.", 409)
            item.update(value)
            return public_item(item)
        if match[2] == "movements" and method == "POST":
            entry = Movement.model_validate(body)
            movements = item.setdefault("movement_ids", {})
            if entry.request_id in movements:
                if movements[entry.request_id] != entry:
                    raise RequestError("Stock movement request already used.", 409)
                return {"on_hand": str(item["on_hand"])}
            delta = entry.quantity if entry.kind == "receive" else -entry.quantity
            if item["on_hand"] + delta < 0:
                raise RequestError("Issue quantity exceeds available stock.", 409)
            item["on_hand"] += delta
            movements[entry.request_id] = entry
            item["movements"].append({"id": str(entry.request_id), "quantity": str(delta), "note": entry.note,
                                      "created_at": datetime.now(UTC).isoformat()})
            return {"on_hand": str(item["on_hand"])}
        if match[2] == "quotes" and method == "POST":
            quote = {"id": str(uuid4()), **Quote.model_validate(body).model_dump()}
            item["quotes"].append(quote)
            return output(quote)
        if match[2] == "plan" and method == "POST":
            today = date.today()
            need = Need.model_validate(body)
            active = sorted((quote for quote in item["quotes"] if quote["quoted_on"] <= today <= quote["valid_until"]),
                            key=lambda quote: (quote["unit_price"], -quote["quoted_on"].toordinal()))
            daily = {}
            for quote in item["quotes"]:
                day, price = quote["quoted_on"], quote["unit_price"]
                if today - timedelta(days=90) <= day <= today:
                    daily[day] = min(daily.get(day, price), price)
            return {"item": public_item(item), "quotes": [output(quote) for quote in reversed(item["quotes"][-30:])],
                    "movements": list(reversed(item["movements"][-30:])), "plan": recommendation(
                        item, active, [{"quoted_on": day, "price": price} for day, price in daily.items()], need)}
    raise RequestError("Endpoint unavailable.", 404)


def dispatch(state, request):
    id, path, method = request["id"], request["path"], request["method"]
    try:
        if path == "/info" and method == "GET":
            data = {"mode": "demo"}
        elif path.startswith("/inventory/"):
            data = inventory_request(state["items"], method, path, request["body"])
        else:
            data = batch_request(state["batches"], method, path, request["body"])
        return {"id": id, "status": 200, "body": jsonable_encoder(data)}
    except RequestError as exc:
        return {"id": id, "status": exc.status, "body": {"detail": str(exc)}}
    except ValidationError as exc:
        return {"id": id, "status": 422, "body": {"detail": [
            {"msg": item["msg"]} for item in exc.errors(include_input=False)]}}
    except (ValueError, TypeError, KeyError, AttributeError):
        return {"id": id, "status": 400, "body": {"detail": "Invalid estimator request."}}


def render():
    st.set_page_config(page_title="Intelligent Estimator", page_icon="📋", layout="wide")
    st.html("""
        <style>
        [data-testid="stAppHeader"], [data-testid="stHeader"] {display:none;}
        [data-testid="stMainBlockContainer"] {padding:0; max-width:none;}
        [data-testid="stElementContainer"]:has(iframe) {line-height:0;}
        iframe[title$=".estimator_workspace"] {display:block; border:0;}
        </style>
    """)
    state = st.session_state.setdefault("estimator", {"batches": {}, "items": {}, "reply": None})
    request = dashboard(reply=state["reply"], key="workspace")
    if isinstance(request, dict) and request.get("id") and request["id"] != (state["reply"] or {}).get("id"):
        state["reply"] = dispatch(state, request)
        st.rerun()


if __name__ == "__main__":
    render()
