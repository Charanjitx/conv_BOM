# Intelligent Estimator & Automated BOM

## Show the Next.js demo without an API key

Install Node.js 22 or newer. From this folder, run:

```bash
cd frontend
npm ci
npm run dev
```

Open <http://localhost:3000>. The sample workspace opens with three documents, 11 line items, and an AED 35,098 priced subtotal. Open **GI rectangular duct**, inspect the excerpt, select **Approved**, add a note, then click **Save review**. The approved subtotal updates. Select **Approved only** and download the CSV. Sample review decisions are saved in the browser, and the sample workspace supports keyword search over its prepared source excerpts.

## Process your own documents

With Docker running, start all three services from the project root:

```bash
docker compose up --build
```

Open the Next.js workspace at <http://localhost:3000>. Use **Process sample files** to exercise the actual upload, job queue, extraction, and review flow, or upload your own files. To run Next.js outside Docker against your own FastAPI server, set `ESTIMATOR_API_URL` in the frontend environment. The default is `http://127.0.0.1:8000`.

| Mode | What runs |
| --- | --- |
| Sample workspace | Prepared results, keyword source search, browser-local reviews, and CSV export |
| Backend with no API key | Real uploads, deterministic extraction for sample-style rows, keyword search, and database-backed reviews |
| Backend with `OPENAI_API_KEY` | Real uploads, OpenAI extraction, pgvector semantic search, and database-backed reviews |

For live mode, copy `.env.example` to `.env`, set `OPENAI_API_KEY`, then run `docker compose up -d --force-recreate app`. Live mode sends extracted text and search queries to OpenAI. Use sample or authorized documents. To require a shared workspace token, set `ESTIMATOR_TOKEN` for the backend and enter it in the dashboard.

To run FastAPI directly, install `requirements.txt`, set `DATABASE_URL` to an existing PostgreSQL server with pgvector, then run `uvicorn app.main:app` from the project root. FastAPI API docs are at <http://localhost:8000/docs>.

## Review and export

- Upload up to 10 text-based PDFs, DOCX, XLSX, CSV, TXT, or Markdown files, each up to 8 MB. Scanned PDFs require OCR first.
- Completed documents appear while the remaining files process. Failed files have a retry control. The latest 100 batches are available in the sidebar.
- Filter by source document, review status, unpriced items, or text. Search passages separately and inspect the excerpt for any row.
- Review each line as pending, approved, or excluded. Database-backed reviews and notes are shared by users of the connected workspace. The latest saved decision wins if two people review the same line.
- Export filtered, approved, or all rows. The CSV includes source evidence and reviewer notes. Totals are separated by currency. Missing rates and currencies stay blank, and excluded rows are omitted from the priced subtotal.

## Extraction and validation

FastAPI queues uploads in PostgreSQL and chunks document text with page or sheet labels. In live mode, pgvector ranks OpenAI embeddings and LangChain requests Pydantic-validated JSON. The backend checks quoted excerpts and field literals against their source and computes amounts with Python Decimal. These checks reduce unsupported values. A model can still pick the wrong value from an excerpt, miss a line, or misread a table, so an estimator reviews the evidence before using the result.

For the interview: “I built a procurement workspace that turns supplier files into a reviewable bill of materials. Each row keeps the source excerpt, and the estimator can approve or exclude it before exporting the estimate.”

## Inventory and purchasing

Open **Inventory & buying** from the Next.js header. Select **Load sample stock** to create two synthetic SKUs, stock receipts, and dated quotes. Re-running the seed keeps existing balances and does not duplicate records. Open the duct SKU for a **Buy now** example and the LED SKU for a **Wait** example. New inventory items default to AED. Sample prices are illustrative UAE-dirham values. The stock ledger records receipts and issues transactionally and rejects issues above available balance.

Create your own SKU with a fixed unit and currency, set the reorder point, target and lead time, then record stock movements and supplier quotes. From a BOM line, **Plan purchase for this line** carries its quantity and unit to the inventory page. Select the matching SKU before applying this demand. The system does not reserve stock or place orders.

Purchase recommendations use on-hand stock minus planned demand, the SKU reorder point and lead time, and the lowest currently valid quote. Its unit price can be compared with the median of the lowest quotes from at least three earlier dates in the last 90 days. A valid quote at least 5% below that baseline can justify buying to restore target stock. Urgent shortfalls prioritize replenishment even when the price is higher. With no valid quote, the workflow requests quote collection. These are explainable decisions from your records without a live market feed or forecast.

## Optional local AI without OpenAI API charges

Install Ollama on your machine and pull both models:

```bash
ollama pull qwen2.5:3b
ollama pull nomic-embed-text
```

Leave `OPENAI_API_KEY` empty and set `OLLAMA_OPENAI_URL=http://host.docker.internal:11434/v1` in `.env` for Docker, or `http://127.0.0.1:11434/v1` if FastAPI is running directly. On Linux, the Ollama listener must be reachable from the container. Run FastAPI directly if Ollama is only bound to localhost. Restart the app service after setting variables. LangChain uses Ollama's OpenAI-compatible chat and embedding endpoints. Re-upload a batch if you want it indexed with the current embedding model. Existing batches remain reviewable.

Hosted OpenAI usage requires available API credit or billing. Eligible promotional credits can cover usage. ChatGPT subscription billing is separate. Inventory and procurement recommendations work regardless of AI configuration.

## Streamlit Community Cloud

Deploy branch `main` with **Main file path** set to `streamlit_app.py`. To start locally, install `requirements.txt` and run `streamlit run streamlit_app.py`. Load the AED sample batch and stock to demonstrate the BOM, inventory, and purchase planner.

The Streamlit app runs the same React BOM and inventory dashboard as the Next.js project. Its built frontend is committed in `streamlit_ui/`, so Community Cloud can serve it without a Node build. To rebuild locally after changing the frontend, install its dependencies with `npm ci --prefix frontend`, install esbuild temporarily with `npm install --prefix /tmp/estimator-ui-build esbuild`, and run `ESTIMATOR_ESBUILD=/tmp/estimator-ui-build/node_modules/esbuild node scripts/build_streamlit_ui.cjs` from the repository root.

The Streamlit app uses rule-based extraction for sample-format BOQs and stores inventory changes in the current browser session. Use the Docker deployment for PostgreSQL persistence, batch history, and optional AI extraction.
