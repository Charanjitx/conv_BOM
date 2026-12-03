from datetime import date, timedelta
from decimal import Decimal
from statistics import median
from typing import Annotated, Literal
from uuid import UUID, uuid4

import asyncpg
from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field, StringConstraints, model_validator

router = APIRouter(prefix="/api/inventory")
Quantity = Annotated[Decimal, Field(ge=0, max_digits=14, decimal_places=4)]
Positive = Annotated[Decimal, Field(gt=0, max_digits=14, decimal_places=4)]
ShortText = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]


class Item(BaseModel):
    sku: Annotated[str, StringConstraints(strip_whitespace=True, to_upper=True, pattern=r"^[a-zA-Z0-9][a-zA-Z0-9_-]{0,39}$")]
    name: ShortText
    unit: ShortText
    currency: Annotated[str, StringConstraints(pattern=r"^[A-Z]{3}$")]
    reorder_point: Quantity
    target_level: Positive
    lead_days: int = Field(ge=0, le=365)

    @model_validator(mode="after")
    def levels(self):
        if self.target_level < self.reorder_point:
            raise ValueError("Target level must cover the reorder point.")
        return self


class Movement(BaseModel):
    request_id: UUID
    kind: Literal["receive", "issue"]
    quantity: Positive
    note: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=240)]


class Quote(BaseModel):
    supplier: ShortText
    unit_price: Positive
    quoted_on: date
    valid_until: date

    @model_validator(mode="after")
    def dates(self):
        if self.quoted_on > date.today() or self.valid_until < self.quoted_on:
            raise ValueError("Quote date must be today or earlier, and validity must end on or after it.")
        return self


class Need(BaseModel):
    quantity: Quantity = Decimal(0)
    days: int | None = Field(default=None, ge=0, le=3650)


def output(row):
    return {key: format(value, "f") if isinstance(value, Decimal) else value for key, value in row.items()}


def recommendation(item, active, daily_history, need):
    after_demand = item["on_hand"] - need.quantity
    suggested = max(Decimal(0), item["target_level"] - after_demand)
    urgent = after_demand <= item["reorder_point"] or (
        suggested > 0 and need.days is not None and need.days <= item["lead_days"]
    )
    best = active[0] if active else None
    comparable = [row["price"] for row in daily_history if not best or row["quoted_on"] < best["quoted_on"]]
    baseline = median(comparable) if len(comparable) >= 3 else None
    discount = (baseline - best["unit_price"]) / baseline if baseline and best else None
    if not suggested:
        action, rationale = "HOLD", "Stock covers the stated demand and target level."
    elif urgent and not best:
        action, rationale = "REQUEST_QUOTES", "Projected stock is at the reorder point or the deadline is within lead time. Obtain a current quote now."
    elif urgent:
        action, rationale = "BUY_NOW", "Projected stock is at the reorder point or the deadline is within lead time. Confirm the quote and availability promptly."
    elif discount is None:
        action, rationale = "REQUEST_QUOTES", "There is no active quote or fewer than three prior quote days for a historical comparison."
    elif discount >= Decimal("0.05"):
        action, rationale = "BUY_NOW", "The best valid quote is at least 5% below the prior daily median, and stock is below target after planned demand."
    else:
        action, rationale = "WAIT", "Stock is above the reorder point after planned demand, and the available quote does not meet the 5% discount threshold."
    return output({
        "action": action, "rationale": rationale, "urgent": urgent and suggested > 0,
        "projected_stock": after_demand, "suggested_quantity": suggested, "history_days": len(comparable),
        "baseline": baseline, "discount_percent": (discount * 100).quantize(Decimal("0.1")) if discount is not None else None,
        "best_quote": output(best) if best else None,
    })


@router.get("/items")
async def list_items(request: Request):
    rows = await request.app.state.pool.fetch("SELECT * FROM stock_items ORDER BY sku")
    return [output(row) for row in rows]


@router.post("/items", status_code=201)
async def create_item(item: Item, request: Request):
    try:
        row = await request.app.state.pool.fetchrow("""
            INSERT INTO stock_items(id,sku,name,unit,currency,reorder_point,target_level,lead_days)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *
        """, uuid4(), item.sku, item.name, item.unit, item.currency, item.reorder_point, item.target_level, item.lead_days)
    except asyncpg.UniqueViolationError as exc:
        raise HTTPException(409, "This SKU already exists.") from exc
    return output(row)


@router.put("/items/{id}")
async def update_item(id: UUID, item: Item, request: Request):
    row = await request.app.state.pool.fetchrow("""
        UPDATE stock_items SET name=$3,reorder_point=$6,target_level=$7,lead_days=$8
        WHERE id=$1 AND sku=$2 AND unit=$4 AND currency=$5 RETURNING *
    """, id, item.sku, item.name, item.unit, item.currency, item.reorder_point, item.target_level, item.lead_days)
    if not row:
        raise HTTPException(409, "Item unavailable. The SKU, unit, and quote currency are fixed for existing stock.")
    return output(row)


@router.post("/items/{id}/movements", status_code=201)
async def movement(id: UUID, entry: Movement, request: Request):
    delta = entry.quantity if entry.kind == "receive" else -entry.quantity
    async with request.app.state.pool.acquire() as connection, connection.transaction():
        item = await connection.fetchrow("SELECT on_hand FROM stock_items WHERE id=$1 FOR UPDATE", id)
        if not item:
            raise HTTPException(404, "SKU not found.")
        result = await connection.execute("""
            INSERT INTO stock_movements(id,item_id,quantity,note) VALUES($1,$2,$3,$4)
            ON CONFLICT (id) DO NOTHING
        """, entry.request_id, id, delta, entry.note)
        if result == "INSERT 0 0":
            prior = await connection.fetchrow("SELECT item_id,quantity,note FROM stock_movements WHERE id=$1", entry.request_id)
            if (prior["item_id"],prior["quantity"],prior["note"]) != (id,delta,entry.note):
                raise HTTPException(409, "Stock movement request already used.")
            return output(item)
        updated = item["on_hand"] + delta
        if updated < 0:
            raise HTTPException(409, "Issue quantity exceeds available stock.")
        if updated >= Decimal("100000000000000"):
            raise HTTPException(409, "Stock balance exceeds the supported limit.")
        await connection.execute("UPDATE stock_items SET on_hand=$2 WHERE id=$1", id, updated)
        return output({"on_hand":updated})


@router.post("/items/{id}/quotes", status_code=201)
async def quote(id: UUID, entry: Quote, request: Request):
    result = await request.app.state.pool.fetchrow("""
        INSERT INTO supplier_quotes(id,item_id,supplier,unit_price,quoted_on,valid_until)
        SELECT $1,id,$3,$4,$5,$6 FROM stock_items WHERE id=$2 RETURNING *
    """, uuid4(), id, entry.supplier, entry.unit_price, entry.quoted_on, entry.valid_until)
    if not result:
        raise HTTPException(404, "SKU not found.")
    return output(result)


@router.post("/items/{id}/plan")
async def plan(id: UUID, need: Need, request: Request):
    today = date.today()
    async with request.app.state.pool.acquire() as connection, connection.transaction(isolation="repeatable_read", readonly=True):
        item = await connection.fetchrow("SELECT * FROM stock_items WHERE id=$1", id)
        if not item:
            raise HTTPException(404, "SKU not found.")
        quotes = await connection.fetch(
            "SELECT * FROM supplier_quotes WHERE item_id=$1 ORDER BY quoted_on DESC,id DESC LIMIT 30", id,
        )
        active = await connection.fetch("""
            SELECT * FROM supplier_quotes WHERE item_id=$1 AND $2 BETWEEN quoted_on AND valid_until
            ORDER BY unit_price,quoted_on DESC,id LIMIT 1
        """, id,today)
        previous = await connection.fetch("""
            SELECT quoted_on,min(unit_price) AS price FROM supplier_quotes
            WHERE item_id=$1 AND quoted_on BETWEEN $2 AND $3
            GROUP BY quoted_on ORDER BY quoted_on
        """, id,today-timedelta(days=90),today)
        movements = await connection.fetch(
            "SELECT * FROM stock_movements WHERE item_id=$1 ORDER BY created_at DESC,id DESC LIMIT 30", id,
        )
    return {
        "item":output(item), "quotes":[output(row) for row in quotes],
        "movements":[output(row) for row in movements], "plan":recommendation(item,active,previous,need),
    }


@router.post("/sample")
async def seed(request: Request):
    today = date.today()
    async with request.app.state.pool.acquire() as connection, connection.transaction():
        for sku, name, unit, stock, floor, target, lead, base, spot in (
            ("DEMO-AED-DUCT","GI rectangular duct","m²",55,20,100,12,85,77),
            ("DEMO-AED-LED","LED panel light","pcs",80,20,100,7,120,128),
        ):
            id = await connection.fetchval("""
                INSERT INTO stock_items(id,sku,name,unit,currency,on_hand,reorder_point,target_level,lead_days)
                VALUES($1,$2,$3,$4,'AED',$5,$6,$7,$8) ON CONFLICT (sku) DO NOTHING RETURNING id
            """, uuid4(),sku,name,unit,stock,floor,target,lead)
            if not id:
                continue
            await connection.execute(
                "INSERT INTO stock_movements(id,item_id,quantity,note) VALUES($1,$2,$3,$4)",
                uuid4(),id,stock,"Synthetic sample opening balance",
            )
            await connection.executemany("INSERT INTO supplier_quotes VALUES($1,$2,$3,$4,$5,$6)", [
                (uuid4(),id,"Sample supplier",Decimal(price),today-timedelta(days=offset),today-timedelta(days=1) if offset else today+timedelta(days=7))
                for offset,price in [(21,base-1),(14,base),(7,base+1),(0,spot)]
            ])
    return {"loaded": True}
