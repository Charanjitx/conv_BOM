'use client';

import Link from 'next/link';
import {access} from '../../lib/access';
import {useCallback, useEffect, useRef, useState, type FormEvent} from 'react';
import {ArrowLeft, CircleAlert, Clock3, Layers3, Package, Plus, ReceiptText, RefreshCw, ShoppingCart} from 'lucide-react';

type Item = {id:string; sku:string; name:string; unit:string; currency:string; on_hand:string; reorder_point:string; target_level:string; lead_days:number};
type Quote = {id:string; supplier:string; unit_price:string; quoted_on:string; valid_until:string};
type Movement = {id:string; quantity:string; note:string; created_at:string};
type Result = {
  item:Item; quotes:Quote[]; movements:Movement[];
  plan:{action:'HOLD'|'BUY_NOW'|'WAIT'|'REQUEST_QUOTES'; rationale:string; urgent:boolean; projected_stock:string;
    suggested_quantity:string; history_days:number; baseline:string|null; discount_percent:string|null; best_quote:Quote|null};
};
const label = {BUY_NOW:'Buy now', WAIT:'Wait', HOLD:'Hold inventory', REQUEST_QUOTES:'Request quotes'};
const today = () => new Date().toISOString().slice(0,10);
const newItem = {sku:'', name:'', unit:'pcs', currency:'AED', reorder_point:'0', target_level:'1', lead_days:0};
const detail = (error:unknown) => (error as Error).message;

export default function Inventory() {
  const [items,setItems] = useState<Item[]>([]);
  const [selected,setSelected] = useState('');
  const [result,setResult] = useState<Result|null>(null);
  const [sourced,setSourced] = useState({name:'',unit:'',quantity:''});
  const [quantity,setQuantity] = useState('0');
  const [days,setDays] = useState('');
  const [tab,setTab] = useState<'quotes'|'movements'>('quotes');
  const [editor,setEditor] = useState<'new'|'edit'|null>(null);
  const [draft,setDraft] = useState(newItem);
  const [busy,setBusy] = useState(false);
  const [loading,setLoading] = useState(false);
  const [connection,setConnection] = useState<'checking'|'online'|'offline'|'locked'>('checking');
  const [token,setToken] = useState('');
  const [status,setStatus] = useState('');
  const [error,setError] = useState('');
  const revision = useRef(0);
  const pendingMovement = useRef<{key:string; id:string}|null>(null);
  const item = items.find(candidate => candidate.id === selected);
  const unitMatches = !sourced.unit || item?.unit.toLowerCase() === sourced.unit.toLowerCase();

  const call = useCallback(async <T,>(path:string,method='GET',data?:unknown): Promise<T> => {
    const headers = new Headers();
    if (access.token) headers.set('Authorization','Bearer ' + access.token);
    if (data !== undefined) headers.set('Content-Type','application/json');
    const response = await fetch('/api/estimator/inventory' + path,{method,headers,body:data === undefined ? undefined : JSON.stringify(data),cache:'no-store'});
    const body = await response.json();
    if (!response.ok) throw Object.assign(new Error(typeof body.detail === 'string' ? body.detail :
      (body.detail || []).map((entry:{msg:string}) => entry.msg).join(' ') || 'Inventory request failed.'),{status:response.status});
    return body as T;
  },[]);

  const refresh = useCallback(async () => {
    const rows = await call<Item[]>('/items');
    setItems(rows);
    setSelected(current => current && rows.some(row => row.id === current) ? current : rows[0]?.id || '');
    return rows;
  },[call]);

  const connect = useCallback(async () => {
    try {await refresh(); setConnection('online'); setError('');}
    catch (e) {setConnection((e as {status?:number}).status === 401 ? 'locked' : 'offline'); setError(detail(e));}
  },[refresh]);

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const source = {name:params.get('item')?.slice(0,100) || '', quantity:params.get('need')?.slice(0,22) || '', unit:params.get('unit')?.slice(0,100) || ''};
    setSourced(source);
    void connect();
  },[connect]);

  const loadPlan = useCallback(async (id:string,need:string,deadline:string) => {
    const version = ++revision.current;
    setLoading(true); setError('');
    try {
      const next = await call<Result>('/items/' + id + '/plan','POST',{quantity:need || '0', days:deadline ? Number(deadline) : null});
      if (version === revision.current) setResult(next);
    } catch (e) { if (version === revision.current) {setError(detail(e)); setResult(null);} }
    finally {if (version === revision.current) setLoading(false);}
  },[call]);

  useEffect(() => {if (selected) void loadPlan(selected,'0','');},[selected,loadPlan]);

  function choose(id:string) {
    if (id === selected) return;
    revision.current++;
    setSelected(id); setResult(null); setQuantity('0'); setDays(''); setStatus('');
  }

  async function mutate(action:() => Promise<void>, message:string) {
    if (busy) return;
    setBusy(true); setStatus(''); setError('');
    try {await action(); setStatus(message);}
    catch (e) {setError(detail(e));}
    finally {setBusy(false);}
  }

  function saveSku(e:FormEvent<HTMLFormElement>) {
    e.preventDefault();
    void mutate(async () => {
      const saved = await call<Item>(editor === 'edit' ? '/items/' + selected : '/items',editor === 'edit' ? 'PUT' : 'POST',draft);
      await refresh();
      if (saved.id === selected) await loadPlan(saved.id,quantity,days);
      else choose(saved.id);
      setEditor(null);
    },editor === 'edit' ? 'Item settings saved.' : 'Stock item created.');
  }

  function saveMovement(e:FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const values = Object.fromEntries(new FormData(form));
    const key = JSON.stringify([selected,values]);
    if (pendingMovement.current?.key !== key) pendingMovement.current = {key,id:crypto.randomUUID()};
    const request_id = pendingMovement.current.id;
    void mutate(async () => {
      await call('/items/' + selected + '/movements','POST',{...values,request_id});
      pendingMovement.current = null;
      form.reset();
      await refresh(); await loadPlan(selected,quantity,days);
    },'Stock movement recorded.');
  }

  function saveQuote(e:FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const values = Object.fromEntries(new FormData(form));
    void mutate(async () => {
      await call('/items/' + selected + '/quotes','POST',values);
      form.reset(); await loadPlan(selected,quantity,days);
    },'Supplier quote saved.');
  }

  const plan = result?.item.id === selected ? result.plan : null;
  const visible = result?.item.id === selected ? result : null;
  const money = (amount:string|null) => amount === null ? '—' : item?.currency + ' ' + amount;
  return <>
    <header className="topbar"><div className="brand"><span className="brand-icon"><Layers3 size={19}/></span> Intelligent Estimator</div>
      <nav className="top-nav"><Link href="/"><ArrowLeft size={15}/> Bill of materials</Link></nav></header>
    <main>
      <div className="heading"><div><p className="context"><Package size={15}/> Procurement workspace</p><h1>Inventory and buying</h1>
        <p className="intro">Track stock movements, compare supplier quotes, and decide when to replenish.</p></div>
        <div className="control-row"><button className="button secondary" disabled={connection!=='online'||busy}
          onClick={() => void mutate(async () => {await call('/sample','POST',{}); await refresh(); if (selected) await loadPlan(selected,quantity,days);},'Synthetic sample SKUs are available.')}>Load sample stock</button>
          <button className="button primary" disabled={connection!=='online'||busy} onClick={() => {setDraft({...newItem,name:sourced.name,unit:sourced.unit || 'pcs'});setEditor('new');}}><Plus size={16}/> New SKU</button></div></div>
      {connection !== 'online' && connection !== 'checking' && <section className="connection-panel"><CircleAlert size={17}/>
        {connection === 'locked' ? <form onSubmit={e => {e.preventDefault();access.token=token;setToken(''); void connect();}}>
          <label htmlFor="inventory-token">Workspace token</label><input id="inventory-token" type="password" value={token} onChange={e => setToken(e.target.value)} required/>
          <button className="button secondary">Connect</button></form> :
          <><span>Start FastAPI and PostgreSQL to use inventory. OpenAI credentials are optional.</span>
            <button className="button secondary" onClick={() => void connect()}><RefreshCw size={14}/> Reconnect</button></>}
      </section>}
      <div className="feedback" aria-live="polite">{error ? <span className="error"><CircleAlert size={16}/>{error}</span> : status}</div>
      <div className="inventory-layout">
        <aside className="panel panel-pad"><h2><Package size={16}/> Stock items</h2>
          <div className="stock-list">{items.map(row => <button className={`history-item ${row.id===selected?'active':''}`} key={row.id} disabled={busy}
            onClick={() => choose(row.id)}><span><strong>{row.name}</strong><small>{row.sku} · {row.on_hand} {row.unit}</small></span>
            {Number(row.on_hand)<=Number(row.reorder_point)&&<span className="badge excluded">Low stock</span>}</button>)}</div>
          {!items.length && <p className="subtle">Create a SKU or load synthetic sample stock.</p>}
        </aside>
        <div className="inventory-main">
          {editor && <section className="panel panel-pad"><h2>{editor==='new'?'New stock item':'Edit stock policy'}</h2>
            <form className="inventory-form" onSubmit={saveSku}>
              <label>SKU<input value={draft.sku} disabled={editor==='edit'} onChange={e => setDraft({...draft,sku:e.target.value.toUpperCase()})} maxLength={40} required/></label>
              <label>Item name<input value={draft.name} onChange={e => setDraft({...draft,name:e.target.value})} maxLength={100} required/></label>
              <label>Unit<input value={draft.unit} disabled={editor==='edit'} onChange={e => setDraft({...draft,unit:e.target.value})} maxLength={100} required/></label>
              <label>Currency code<input value={draft.currency} disabled={editor==='edit'} onChange={e => setDraft({...draft,currency:e.target.value.toUpperCase()})} pattern="[A-Z]{3}" maxLength={3} required/></label>
              <label>Reorder point<input type="number" step=".0001" min="0" value={draft.reorder_point} onChange={e => setDraft({...draft,reorder_point:e.target.value})} required/></label>
              <label>Target stock<input type="number" step=".0001" min=".0001" value={draft.target_level} onChange={e => setDraft({...draft,target_level:e.target.value})} required/></label>
              <label>Lead time (days)<input type="number" min="0" max="365" value={draft.lead_days} onChange={e => setDraft({...draft,lead_days:Number(e.target.value)})} required/></label>
              <div className="control-row"><button className="button primary" disabled={busy}>Save SKU</button><button type="button" className="button secondary" disabled={busy} onClick={() => setEditor(null)}>Cancel</button></div>
            </form>
          </section>}
          {!item && sourced.name && <section className="panel panel-pad">
            <h2>BOM demand for {sourced.name}</h2><p className="subtle">{sourced.quantity} {sourced.unit} · Create or load a matching stock item to evaluate this demand.</p>
          </section>}
          {item && <>
          <section className="panel panel-pad">
            <div className="result-head compact"><div><h2>{item.name}</h2><p className="subtle">{item.sku} · {item.currency} per {item.unit}</p></div>
              <button className="button secondary" disabled={busy} onClick={() => {setDraft(item);setEditor('edit');}}>Edit stock policy</button></div>
            <div className="stock-metrics">
              <div><small>On hand</small><strong>{item.on_hand} {item.unit}</strong></div><div><small>Reorder point</small><strong>{item.reorder_point} {item.unit}</strong></div>
              <div><small>Target</small><strong>{item.target_level} {item.unit}</strong></div><div><small>Lead time</small><strong>{item.lead_days} days</strong></div>
            </div>
          </section>
          <section className="panel panel-pad purchase-panel">
            <h2><ShoppingCart size={17}/> Purchase timing</h2>
            {sourced.name && <div className="bom-demand"><span>BOM demand for {sourced.name} · {sourced.quantity} {sourced.unit}</span>
              <button className="button secondary" disabled={!unitMatches||busy||loading||!sourced.quantity} onClick={() => {setQuantity(sourced.quantity);void loadPlan(selected,sourced.quantity,days);}}>Use BOM quantity</button>
              {!unitMatches && <small>Select an inventory item with the same unit before applying this demand.</small>}</div>}
            <form className="inventory-form" onSubmit={e => {e.preventDefault();void loadPlan(selected,quantity,days);}}>
              <label>Planned demand ({item.unit})<input type="number" step=".0001" min="0" value={quantity} onChange={e => setQuantity(e.target.value)} required/></label>
              <label>Days until needed<input type="number" min="0" max="3650" value={days} onChange={e => setDays(e.target.value)} placeholder="Optional"/></label>
              <button className="button primary" disabled={loading||busy}>{loading?'Evaluating…':'Evaluate purchase'}</button>
            </form>
            {plan && <div className="decision-card" aria-live="polite">
              <h3>{label[plan.action]}{plan.urgent&&<span className="badge excluded">Urgent</span>}</h3>
              <p>{plan.rationale}</p>
              <dl><div><dt>Projected stock</dt><dd>{plan.projected_stock} {item.unit}</dd></div>
                <div><dt>Suggested order</dt><dd>{plan.suggested_quantity} {item.unit}</dd></div>
                <div><dt>Best active quote</dt><dd>{money(plan.best_quote?.unit_price ?? null)}{plan.best_quote && <small>{plan.best_quote.supplier} · valid until {plan.best_quote.valid_until}</small>}</dd></div>
                <div><dt>Prior quote median</dt><dd>{money(plan.baseline)}<small>{plan.history_days} prior quote days{plan.discount_percent!==null && ` · ${plan.discount_percent}% discount vs median`}</small></dd></div></dl>
              <p className="subtle">Based on recorded quotes and current stock policy. The app does not predict future prices or place orders.</p>
            </div>}
          </section>
          <section className="panel">
            <div className="tabs"><button aria-pressed={tab==='quotes'} onClick={() => setTab('quotes')}><ReceiptText size={15}/> Supplier quotes</button>
              <button aria-pressed={tab==='movements'} onClick={() => setTab('movements')}><Clock3 size={15}/> Stock ledger</button></div>
            <div className="panel-pad">
              {tab==='quotes' ? <>
                <form className="inventory-form" onSubmit={saveQuote} key={selected}>
                  <label>Supplier<input name="supplier" maxLength={100} required/></label>
                  <label>Unit price ({item.currency})<input name="unit_price" type="number" min=".0001" step=".0001" required/></label>
                  <label>Quote date<input name="quoted_on" type="date" defaultValue={today()} max={today()} required/></label>
                  <label>Valid until<input name="valid_until" type="date" defaultValue={today()} required/></label>
                  <button className="button primary" disabled={busy||loading}>Add quote</button>
                </form>
                <div className="table-scroll ledger"><table><thead><tr><th>Supplier</th><th>Unit price</th><th>Quoted</th><th>Valid until</th></tr></thead>
                  <tbody>{visible?.quotes.map(quote => <tr key={quote.id}><td>{quote.supplier}</td><td>{money(quote.unit_price)}</td><td>{quote.quoted_on}</td><td>{quote.valid_until}</td></tr>)}</tbody></table>
                  {!visible?.quotes.length&&<p className="subtle">No quotes recorded.</p>}</div>
              </> : <>
                <form className="inventory-form" onSubmit={saveMovement} key={selected}>
                  <label>Movement<select name="kind"><option value="receive">Receive stock</option><option value="issue">Issue stock</option></select></label>
                  <label>Quantity ({item.unit})<input name="quantity" type="number" min=".0001" step=".0001" required/></label>
                  <label>Reference or reason<input name="note" maxLength={240} required/></label>
                  <button className="button primary" disabled={busy||loading}>Record movement</button>
                </form>
                <div className="table-scroll ledger"><table><thead><tr><th>Reference</th><th>Change</th><th>Recorded</th></tr></thead>
                  <tbody>{visible?.movements.map(row => <tr key={row.id}><td>{row.note}</td><td>{Number(row.quantity)>0?'+':''}{row.quantity} {item.unit}</td><td>{new Date(row.created_at).toLocaleString()}</td></tr>)}</tbody></table>
                  {!visible?.movements.length&&<p className="subtle">No stock movements recorded.</p>}</div>
              </>}
            </div>
          </section>
          </>}
        </div>
      </div>
    </main>
  </>;
}
