"""Streamlit Community Cloud entrypoint for the AED estimator demo."""
import csv
import io
from datetime import date, timedelta
from decimal import Decimal
from pathlib import Path

import streamlit as st

from app.inventory import Need, recommendation
from app.pipeline import SUPPORTED, extract_demo, read_chunks, validate_rows

ROOT = Path(__file__).resolve().parent
RECOMMENDATIONS = {
    "BUY_NOW": "Buy now", "WAIT": "Wait", "HOLD": "Hold inventory", "REQUEST_QUOTES": "Request quotes",
}


def process(files):
    rows, errors = [], []
    for name, data in files:
        try:
            if Path(name).suffix.lower() not in SUPPORTED or not 0 < len(data) <= 8_000_000:
                raise ValueError("Choose a supported document up to 8 MB.")
            chunks = read_chunks(name, data)
            extracted, _ = validate_rows(extract_demo(chunks), chunks)
            if not extracted:
                errors.append(f"{name}: No sample-format line items found.")
            rows.extend({**row, "document": name} for row in extracted)
        except ValueError as exc:
            errors.append(f"{name}: {exc}")
        except Exception:
            errors.append(f"{name}: Unable to read this document.")
    return rows, errors


def csv_export(rows):
    out = io.StringIO()
    fields = ["document", "item", "quantity", "unit", "rate", "currency", "amount", "location", "quote"]
    writer = csv.DictWriter(out, fieldnames=fields)
    writer.writeheader()
    for row in rows:
        writer.writerow({key: "'" + value if isinstance(value, str) and
                         (value.lstrip().startswith(("=", "+", "-", "@")) or value.startswith(("\t", "\r", "\n"))) else value
                         for key, value in ((key, row[key]) for key in fields)})
    return out.getvalue()


def bom():
    uploads = st.file_uploader("Upload up to 10 BOQ documents", type=sorted(ext[1:] for ext in SUPPORTED), accept_multiple_files=True)
    if st.button("Load AED sample batch"):
        st.session_state.batch = process((path.name, path.read_bytes()) for path in sorted((ROOT / "samples").iterdir()))
    if st.button("Process uploaded files", disabled=not uploads, type="primary"):
        if len(uploads) > 10:
            st.error("Select at most 10 files.")
        else:
            st.session_state.batch = process((file.name, file.getvalue()) for file in uploads)
    st.caption("Rule-based extraction supports BOQ rows such as Item | Quantity | Unit | AED 85. Scanned PDFs require OCR first.")
    rows, errors = st.session_state.get("batch", ([], []))
    for error in errors:
        st.warning(error)
    if not rows:
        return
    totals = {}
    for row in rows:
        if row["amount"] is not None:
            code = row["currency"]
            totals[code] = totals.get(code, Decimal(0)) + Decimal(row["amount"])
    left, right = st.columns(2)
    left.metric("BOM line items", len(rows))
    right.metric("Priced subtotal", " · ".join(f"{code} {amount:,.2f}" for code, amount in sorted(totals.items())) or "—")
    st.dataframe([{k: row[k] for k in ("item", "quantity", "unit", "currency", "rate", "amount", "document")} for row in rows], hide_index=True)
    index = st.selectbox("Review source evidence", range(len(rows)), format_func=lambda i: f"{i + 1}. {rows[i]['item']}")
    st.code(rows[index]["quote"], language=None)
    st.download_button("Download BOM CSV", csv_export(rows), "bom.csv", "text/csv")


def seed_items():
    return {
        sku: {"name": name, "unit": unit, "on_hand": Decimal(on_hand), "reorder_point": Decimal(floor),
              "target_level": Decimal(target), "lead_days": lead, "quotes": [
                  {"supplier": "Sample supplier", "unit_price": Decimal(price),
                   "quoted_on": date.today() - timedelta(days=age),
                   "valid_until": date.today() + timedelta(days=7 if age == 0 else -1)}
                  for age, price in ((21, base - 1), (14, base), (7, base + 1), (0, spot))
              ], "movements": []}
        for sku, name, unit, on_hand, floor, target, lead, base, spot in (
            ("DUCT", "GI rectangular duct", "m²", 55, 20, 100, 12, 85, 77),
            ("LED", "LED panel light", "pcs", 80, 20, 100, 7, 120, 128),
        )
    }


def inventory():
    st.caption("Inventory and quotes are stored for this browser session. Prices and stock in the sample are illustrative.")
    if "inventory" not in st.session_state:
        st.session_state.inventory = {}
    items = st.session_state.inventory
    if st.button("Load AED sample stock"):
        for sku, item in seed_items().items():
            items.setdefault(sku, item)
    with st.expander("Create inventory item"):
        with st.form("new_sku", clear_on_submit=True):
            sku = st.text_input("SKU", max_chars=40)
            name = st.text_input("Item name", max_chars=100)
            unit = st.text_input("Unit", "pcs", max_chars=20)
            floor = st.number_input("Reorder point", min_value=0.0, step=1.0)
            target = st.number_input("Target stock", min_value=1.0, step=1.0)
            lead = st.number_input("Lead time in days", min_value=0, max_value=365)
            if st.form_submit_button("Create item"):
                sku = sku.strip().upper()
                if not (sku and name.strip() and unit.strip()) or sku in items or floor > target:
                    st.error("Use a unique SKU, item name, unit, and a target at or above the reorder point.")
                else:
                    items[sku] = {"name": name.strip(), "unit": unit.strip(), "on_hand": Decimal(0),
                                  "reorder_point": Decimal(str(floor)), "target_level": Decimal(str(target)),
                                  "lead_days": lead, "quotes": [], "movements": []}
    if not items:
        return
    sku = st.selectbox("Inventory item", list(items), format_func=lambda key: f"{key} · {items[key]['name']}")
    item = items[sku]
    with st.expander("Record stock movement"):
        with st.form(f"movement_{sku}", clear_on_submit=True):
            kind = st.selectbox("Movement type", ["Receive", "Issue"])
            qty = st.number_input("Movement quantity", min_value=0.0, step=1.0)
            note = st.text_input("Reference", max_chars=240)
            if st.form_submit_button("Save movement"):
                delta = Decimal(str(qty)) * (1 if kind == "Receive" else -1)
                if not delta or not note.strip() or item["on_hand"] + delta < 0:
                    st.error("Enter a positive quantity and a reference. Issues cannot exceed on-hand stock.")
                else:
                    item["on_hand"] += delta
                    item["movements"].append({"Date": date.today(), "Change": str(delta), "Reference": note.strip()})
    with st.expander("Record supplier quote"):
        with st.form(f"quote_{sku}", clear_on_submit=True):
            supplier = st.text_input("Supplier", max_chars=100)
            price = st.number_input("Unit price in AED", min_value=0.0, step=0.01)
            quoted = st.date_input("Quote date", max_value=date.today())
            expiry = st.date_input("Valid until")
            if st.form_submit_button("Save quote"):
                if not supplier.strip() or not price or not quoted or not expiry or expiry < quoted:
                    st.error("Enter a supplier, a positive price, and valid quote dates.")
                else:
                    item["quotes"].append({"supplier": supplier.strip(), "unit_price": Decimal(str(price)),
                                           "quoted_on": quoted, "valid_until": expiry})
    st.metric("On-hand stock", f"{item['on_hand']} {item['unit']}")
    matching = [row for row in st.session_state.get("batch", ([], []))[0]
                if row["unit"].casefold() == item["unit"].casefold()]
    choice = st.selectbox("Demand source", range(len(matching) + 1),
                          format_func=lambda i: "Enter manually" if i == 0 else f"{matching[i-1]['item']} · {matching[i-1]['quantity']} {item['unit']}")
    demand = Decimal(matching[choice - 1]["quantity"]) if choice else Decimal(str(st.number_input("Planned quantity", min_value=0.0, step=1.0)))
    urgent_date = st.checkbox("Set a deadline")
    days = st.number_input("Days until needed", min_value=0, max_value=3650) if urgent_date else None
    today = date.today()
    active = sorted((quote for quote in item["quotes"] if quote["quoted_on"] <= today <= quote["valid_until"]),
                    key=lambda quote: (quote["unit_price"], -quote["quoted_on"].toordinal()))
    daily = {}
    for quote in item["quotes"]:
        day, price = quote["quoted_on"], quote["unit_price"]
        if today - timedelta(days=90) <= day <= today:
            daily[day] = min(daily.get(day, price), price)
    try:
        need = Need(quantity=demand, days=days)
    except ValueError:
        st.error("Demand must fit the supported inventory precision of four decimal places.")
        return
    plan = recommendation(item, active, [{"quoted_on": day, "price": price} for day, price in daily.items()], need)
    st.subheader(RECOMMENDATIONS[plan["action"]])
    st.write(plan["rationale"])
    left, right = st.columns(2)
    left.metric("Suggested order", f"{plan['suggested_quantity']} {item['unit']}")
    best = plan["best_quote"]
    right.metric("Best active unit quote", f"AED {Decimal(best['unit_price']):,.2f}" if best else "—")
    with st.expander("Quote history and stock ledger"):
        st.write("Supplier quotes (AED)")
        if item["quotes"]:
            st.dataframe([{**quote, "unit_price": str(quote["unit_price"])} for quote in item["quotes"]], hide_index=True)
        st.write("Stock movements")
        if item["movements"]:
            st.dataframe(item["movements"], hide_index=True)


def render():
    st.set_page_config(page_title="Intelligent Estimator", page_icon="📋", layout="wide")
    st.title("Intelligent Estimator")
    st.caption("AED bill of materials, stock ledger, and purchase timing")
    estimate, stock = st.tabs(["Bill of materials", "Inventory & buying"])
    with estimate:
        bom()
    with stock:
        inventory()


if __name__ == "__main__":
    render()
