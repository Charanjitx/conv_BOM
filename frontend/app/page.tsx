'use client';

import Link from 'next/link';
import {access} from '../lib/access';
import {useCallback, useEffect, useMemo, useRef, useState, type FormEvent} from 'react';
import {
  ArrowDownToLine, ArrowLeft, ArrowRight, CheckCircle2, ChevronRight, CircleAlert,
  ClipboardList, Database, FileText, FolderOpen, Layers3, Search, UploadCloud, X,
} from 'lucide-react';
import sample from '../lib/sample.json';
import {downloadCsv, flatten, totals, type Batch, type Decision, type DocumentRecord,
  type Evidence, type Review, type Summary} from '../lib/bom';

const sampleBatch: Batch = {id:'sample', documents: sample.documents as DocumentRecord[]};
const storageKey = 'estimator.sample.reviews.v1';
const labels = {pending:'Pending', approved:'Approved', excluded:'Excluded'};
const sizeLimit = 8_000_000;
const extensions = /\.(pdf|docx|xlsx|csv|txt|md)$/i;

function applyReview(batch: Batch, docId: string, index: number, review: Review): Batch {
  return {...batch, documents: batch.documents.map(doc => doc.id === docId
    ? {...doc, reviews:{...doc.reviews, [index]:review}} : doc)};
}

function loadSample() {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) || '{}') as Record<string, Record<string, Review>>;
    return {...sampleBatch, documents: sampleBatch.documents.map(doc => ({...doc, reviews:saved[doc.id] || {}}))};
  } catch { return sampleBatch; }
}

export default function Workspace() {
  const [batch, setBatch] = useState<Batch>(sampleBatch);
  const [history, setHistory] = useState<Summary[]>([]);
  const [connection, setConnection] = useState<'checking'|'demo'|'live'|'local'|'offline'|'locked'>('checking');
  const [token, setToken] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [uploading, setUploading] = useState(false);
  const [requested, setRequested] = useState('');
  const [retrying, setRetrying] = useState('');
  const [query, setQuery] = useState('');
  const [decision, setDecision] = useState<'all'|'unpriced'|Decision>('all');
  const [documentId, setDocumentId] = useState('all');
  const [sort, setSort] = useState('source');
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState('');
  const [draft, setDraft] = useState<Review>({decision:'pending', note:''});
  const [saving, setSaving] = useState(false);
  const [sourceQuery, setSourceQuery] = useState('');
  const [hits, setHits] = useState<Evidence[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState('');
  const [inspector, setInspector] = useState<'line'|'search'>('line');
  const [exportScope, setExportScope] = useState<'filtered'|'approved'|'all'>('filtered');
  const input = useRef<HTMLInputElement>(null);
  const workspaceVersion = useRef(0);
  const searchVersion = useRef(0);
  const dragDepth = useRef(0);
  const [dragging, setDragging] = useState(false);
  const local = batch.id === 'sample';
  const connected = connection === 'live' || connection === 'local' || connection === 'demo';

  const api = useCallback(async <T,>(path: string, init: RequestInit = {}): Promise<T> => {
    const headers = new Headers(init.headers);
    if (access.token) headers.set('Authorization', 'Bearer ' + access.token);
    const response = await fetch('/api/estimator' + path, {...init, headers, cache:'no-store'});
    const body = await response.json();
    if (!response.ok) throw Object.assign(new Error(typeof body.detail === 'string' ? body.detail : 'Request failed.'), {status:response.status});
    return body as T;
  }, []);

  const readHistory = useCallback(async () => {
    try { setHistory(await api<Summary[]>('/batches')); }
    catch (e) { setError((e as Error).message); }
  }, [api]);

  const connect = useCallback(async () => {
    try {
      const info = await api<{mode:'live'|'local'|'demo'}>('/info');
      setConnection(info.mode);
      await readHistory();
    } catch (e) {
      setConnection((e as {status?:number}).status === 401 ? 'locked' : 'offline');
    }
  }, [api, readHistory]);

  useEffect(() => {
    setBatch(loadSample());
    const id = location.hash.slice(1);
    if (/^[a-f0-9-]{36}$/i.test(id)) setRequested(id);
    void connect();
  }, [connect]);

  const showBatch = useCallback((next: Batch) => {
    workspaceVersion.current++;
    searchVersion.current++;
    setBatch(next); setSelected(''); setQuery(''); setDecision('all'); setDocumentId('all');
    setPage(0); setHits(null); setSourceQuery(''); setSearching(false); setSearchError('');
    setInspector('line'); setError(''); setNotice('');
    historyReplace(next.id === 'sample' ? '' : '#' + next.id);
  }, []);

  useEffect(() => {
    if (!connected || !requested) return;
    let active = true;
    api<Batch>('/batches/' + requested).then(next => {if (active) showBatch(next);})
      .catch(e => {if (active) setError(e.message);})
      .finally(() => {if (active) setRequested('');});
    return () => {active = false;};
  }, [api, connected, requested, showBatch]);

  const pending = batch.documents.filter(doc => doc.status === 'queued').length;
  useEffect(() => {
    if (local || !pending) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const updated = await api<Batch>('/batches/' + batch.id);
        if (!active) return;
        setBatch(updated);
        if (updated.documents.some(doc => doc.status === 'queued')) timer = setTimeout(poll, 1400);
        else {setNotice('Batch finished. Review the extracted lines and any failed documents.'); void readHistory();}
      } catch (e) {
        if (!active) return;
        setError((e as Error).message);
        timer = setTimeout(poll, 4500);
      }
    };
    timer = setTimeout(poll, 700);
    return () => {active = false; clearTimeout(timer);};
  }, [api, batch.id, local, pending, readHistory]);

  const rows = useMemo(() => flatten(batch.documents), [batch.documents]);
  const approved = useMemo(() => rows.filter(row => row.decision === 'approved'), [rows]);
  const included = rows.filter(row => row.decision !== 'excluded');
  const missing = included.filter(row => row.amount === null).length;
  const rejected = batch.documents.reduce((sum, doc) => sum + (doc.result?.rejected || 0), 0);
  const completed = batch.documents.filter(doc => doc.status === 'complete').length;
  const current = rows.find(row => row.key === selected);
  const filtered = useMemo(() => {
    const term = query.trim().toLocaleLowerCase();
    const matches = rows.filter(row =>
      (documentId === 'all' || row.docId === documentId) &&
      (decision === 'all' || (decision === 'unpriced' ? row.amount === null : row.decision === decision)) &&
      (!term || [row.item,row.filename,row.quote].some(value => value.toLocaleLowerCase().includes(term)))
    );
    if (sort === 'item') matches.sort((a,b) => a.item.localeCompare(b.item));
    if (sort === 'review') matches.sort((a,b) => ['pending','approved','excluded'].indexOf(a.decision) - ['pending','approved','excluded'].indexOf(b.decision));
    return matches;
  }, [rows, query, documentId, decision, sort]);
  const pageCount = Math.max(1, Math.ceil(filtered.length / 10));
  const pageNumber = Math.min(page, pageCount - 1);
  const exportRows = exportScope === 'approved' ? approved : exportScope === 'all' ? rows : filtered;

  function choose(next: File[]) {
    if (!next.length) return;
    if (next.length > 10 || next.some(file => !extensions.test(file.name) || file.size < 1 || file.size > sizeLimit)) {
      setError('Choose 1–10 supported files, each between 1 byte and 8 MB.');
      return;
    }
    setFiles(next); setError('');
  }

  async function run(sampleFiles = false) {
    if (!connected || uploading || saving || retrying) return;
    const selectedFiles = sampleFiles ? sample.files.map(file => new File([file.text], file.name)) : files;
    if (!selectedFiles.length) return;
    setUploading(true); setRequested(''); setNotice('Submitting batch…'); setError('');
    let created = '';
    try {
      const form = new FormData();
      selectedFiles.forEach(file => form.append('files', file));
      ({id:created} = await api<{id:string}>('/batches', {method:'POST',body:form}));
      if (!sampleFiles) {setFiles([]); if (input.current) input.current.value = '';}
      showBatch(await api<Batch>('/batches/' + created));
      setNotice('Batch submitted. You can open completed documents as they arrive.');
      void readHistory();
    } catch (e) {
      setError((e as Error).message); setNotice('');
      if (created) {setRequested(created); void readHistory();}
    } finally { setUploading(false); }
  }

  async function retry(docId: string) {
    setRetrying(docId); setError('');
    const version = workspaceVersion.current;
    try {
      await api('/documents/' + docId + '/retry', {method:'POST'});
      if (version === workspaceVersion.current) {
        setBatch(await api<Batch>('/batches/' + batch.id));
        setNotice('Document queued again.');
      }
    } catch (e) { if (version === workspaceVersion.current) setError((e as Error).message); }
    finally { setRetrying(''); }
  }

  async function saveReview(e: FormEvent) {
    e.preventDefault();
    if (!current || pending || saving) return;
    setSaving(true); setError(''); setNotice('');
    try {
      const saved = local ? {...draft, note:draft.note.trim()} : await api<Review>(
        '/documents/' + current.docId + '/rows/' + current.index + '/review',
        {method:'PUT', headers:{'Content-Type':'application/json'}, body:JSON.stringify(draft)},
      );
      const updated = applyReview(batch, current.docId, current.index, saved);
      setBatch(updated);
      setDraft(saved);
      if (local) {
        try { localStorage.setItem(storageKey, JSON.stringify(Object.fromEntries(updated.documents.map(doc => [doc.id, doc.reviews])))); }
        catch { setError('Review saved for this session. Browser storage is unavailable.'); return; }
      }
      setNotice('Review saved.');
    } catch (e) { setError((e as Error).message); }
    finally {setSaving(false);}
  }

  async function searchSources(e: FormEvent) {
    e.preventDefault();
    const term = sourceQuery.trim();
    if (!term) return;
    const version = ++searchVersion.current;
    setSearching(true); setHits(null); setSearchError('');
    try {
      const result = local ? rows.filter(row => row.quote.toLowerCase().includes(term.toLowerCase())).slice(0,6)
        .map(row => ({filename:row.filename,location:row.location,body:row.quote}))
        : await api<Evidence[]>('/batches/' + batch.id + '/search', {
          method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({query:term}),
        });
      if (version === searchVersion.current) setHits(result);
    } catch (err) { if (version === searchVersion.current) setSearchError((err as Error).message); }
    finally { if (version === searchVersion.current) setSearching(false); }
  }

  return <>
    <header className="topbar">
      <div className="brand"><span className="brand-icon"><Layers3 size={19}/></span> Intelligent Estimator</div>
      <nav className="top-nav"><Link href="/inventory">Inventory & buying</Link><span className="connection"><i className={connected ? 'online' : ''}/>{{
        checking:'Connecting', demo:'Local extraction', live:'OpenAI connected', local:'Ollama connected', offline:'Sample available', locked:'API locked',
      }[connection]}</span></nav>
    </header>
    <main>
      <div className="heading">
        <div><p className="context"><Database size={14}/> Procurement workspace</p><h1>Bill of materials</h1>
          <p className="intro">Process supplier documents, verify extracted quantities, and export a reviewed estimate.</p></div>
        <button className="button secondary" disabled={saving || uploading || !!retrying} onClick={() => {setRequested(''); showBatch(loadSample());}}><FolderOpen size={16}/> Open sample</button>
      </div>
      {(connection === 'locked' || connection === 'offline') && <section className="connection-panel">
        <CircleAlert size={18}/>
        {connection === 'locked' ? <form onSubmit={e => {e.preventDefault(); access.token=token; setToken(''); void connect();}}>
          <label htmlFor="token">Connect to the estimator API</label>
          <input id="token" type="password" placeholder="Workspace token" value={token} onChange={e => setToken(e.target.value)} required/>
          <button className="button secondary">Connect</button>
        </form> : <><span>Sample workspace is ready. Connect FastAPI to process your own documents.</span>
          <button className="button secondary" onClick={() => void connect()}>Reconnect</button></>}
      </section>}
      <div className="metrics">
        <Metric label="Documents processed" value={`${completed} / ${batch.documents.length}`} detail={pending ? `${pending} in the queue` : local ? 'Mechanical, electrical and plumbing' : 'Completed in this batch'}/>
        <Metric label="BOM line items" value={String(rows.length)} detail={`${approved.length} approved · ${missing} unpriced`}/>
        <Metric label="Priced subtotal" value={totals(included).join(' · ') || '—'} detail="Excludes unpriced and excluded lines"/>
        <Metric label="Approved subtotal" value={totals(approved).join(' · ') || '—'} detail="Approved lines with a confirmed price"/>
      </div>
      <div className="feedback" aria-live="polite">{error ? <span className="error"><CircleAlert size={15}/>{error}</span> : notice ? <span><CheckCircle2 size={15}/>{notice}</span> : null}</div>
      <div className="workspace">
        <aside className="sidebar" aria-label="Batches and documents">
          <section className="panel panel-pad">
            <h2><UploadCloud size={17}/> Intake</h2>
            <label className={`drop ${dragging ? 'dragging' : ''} ${!connected ? 'disabled' : ''}`}
              onDragEnter={e => {e.preventDefault(); if (connected) {dragDepth.current++; setDragging(true);}}}
              onDragOver={e => e.preventDefault()}
              onDragLeave={e => {e.preventDefault(); if (--dragDepth.current <= 0) {dragDepth.current=0; setDragging(false);}}}
              onDrop={e => {e.preventDefault(); dragDepth.current=0; setDragging(false); if (connected) choose(Array.from(e.dataTransfer.files));}}>
              <UploadCloud size={21}/><strong>Choose or drop documents</strong><small>PDF, DOCX, XLSX, CSV, TXT, MD</small>
              <input ref={input} aria-label="Choose documents" type="file" accept=".pdf,.docx,.xlsx,.csv,.txt,.md" multiple
                disabled={!connected || uploading} onChange={e => {choose(Array.from(e.target.files || [])); e.target.value='';}}/>
            </label>
            {files.length > 0 && <ul className="files">{files.map((file,index) => <li key={index}><span>{file.name}</span>
              <button className="icon" aria-label={`Remove ${file.name}`} onClick={() => setFiles(files.filter((_,i) => i !== index))}><X size={14}/></button></li>)}</ul>}
            <button className="button primary wide" disabled={!connected || !files.length || uploading || saving || !!retrying} onClick={() => void run()}>
              {uploading ? 'Submitting…' : `Process batch${files.length ? ` (${files.length})` : ''}`}</button>
            {connected && <button className="button text-button wide" disabled={uploading || saving || !!retrying} onClick={() => void run(true)}>Process sample files</button>}
          </section>
          <section className="panel panel-pad">
            <h2><FolderOpen size={17}/> Recent batches</h2>
            <button className={`history-item ${local ? 'active' : ''}`} disabled={saving || uploading || !!retrying} onClick={() => {setRequested(''); showBatch(loadSample());}}>
              <span><strong>Sample batch</strong><small>3 source documents</small></span><ChevronRight size={15}/></button>
            <div className="history-list">{history.map(item => <button className={`history-item ${item.id === batch.id ? 'active' : ''}`} key={item.id}
              disabled={saving || uploading || !!retrying || !!requested} onClick={() => setRequested(item.id)}>
              <span><strong title={item.first_filename}>{item.first_filename}</strong>
                <small>{item.complete}/{item.total} processed{item.failed ? ` · ${item.failed} failed` : ''} · {new Date(item.created_at).toLocaleDateString()}</small></span><ChevronRight size={15}/>
            </button>)}</div>
          </section>
          <section className="panel panel-pad">
            <h2><FileText size={17}/> Batch documents</h2>
            <ul className="documents">{batch.documents.map(doc => <li key={doc.id}>
              <strong title={doc.filename}>{doc.filename}</strong><small>{doc.status === 'complete'
                ? `${doc.result?.rows.length || 0} lines · ${doc.result?.chunks || 0} chunks`
                : doc.status === 'queued' ? 'Queued or processing' : doc.error || 'Processing failed'}</small>
              {doc.status === 'failed' && <button className="button secondary retry" disabled={!!retrying || uploading || saving} onClick={() => void retry(doc.id)}>Retry</button>}
            </li>)}</ul>
          </section>
        </aside>
        <section className="panel results">
          <div className="result-head">
            <div><h2><ClipboardList size={18}/> Extracted items</h2><p className="subtle">
              {local ? 'Sample output · keyword search' : (connection === 'live' || connection === 'local') ? 'Source-backed extraction · semantic search' : 'Rule-based extraction · keyword search'}
              {rejected > 0 && ` · ${rejected} failed evidence checks`}</p></div>
            <div className="export">
              <select aria-label="Export scope" value={exportScope} onChange={e => setExportScope(e.target.value as typeof exportScope)}>
                <option value="filtered">Filtered rows</option><option value="all">All rows</option><option value="approved">Approved only</option>
              </select>
              <button className="button secondary" disabled={!exportRows.length || !!pending}
                onClick={() => downloadCsv(exportRows, 'bom-' + exportScope + '.csv')}><ArrowDownToLine size={15}/> CSV</button>
            </div>
          </div>
          <div className="filters">
            <label className="filter-search"><Search size={15}/><input aria-label="Filter line items" placeholder="Filter items or evidence"
              value={query} onChange={e => {setQuery(e.target.value); setPage(0);}}/></label>
            <select aria-label="Filter by document" value={documentId} onChange={e => {setDocumentId(e.target.value); setPage(0);}}>
              <option value="all">All documents</option>{batch.documents.map(doc => <option key={doc.id} value={doc.id}>{doc.filename}</option>)}
            </select>
            <select aria-label="Filter by review" value={decision} onChange={e => {setDecision(e.target.value as typeof decision); setPage(0);}}>
              <option value="all">All reviews</option><option value="pending">Pending</option><option value="approved">Approved</option>
              <option value="excluded">Excluded</option><option value="unpriced">Unpriced</option>
            </select>
            <select aria-label="Sort line items" value={sort} onChange={e => {setSort(e.target.value); setPage(0);}}>
              <option value="source">Source order</option><option value="item">Item name</option><option value="review">Review status</option>
            </select>
          </div>
          <div className="table-scroll">
            <table>
              <thead><tr><th>Item / Source</th><th>Quantity</th><th>Unit rate</th><th>Amount</th><th>Review</th></tr></thead>
              <tbody>{filtered.slice(pageNumber*10,pageNumber*10+10).map(row => <tr key={row.key} className={row.key === selected ? 'selected' : ''}>
                <td><button className="row-item" disabled={saving} onClick={() => {
                  setSelected(row.key); setDraft({decision:row.decision,note:row.note}); setInspector('line');
                  if (window.matchMedia('(max-width: 1000px)').matches) requestAnimationFrame(() => globalThis.document.getElementById('evidence-panel')?.scrollIntoView({block:'nearest',behavior:'smooth'}));
                }}>{row.item}</button><small>{row.filename}</small></td>
                <td>{row.quantity} {row.unit}</td><td>{row.rate === null ? '—' : [row.currency,row.rate].filter(Boolean).join(' ')}</td>
                <td>{row.amount === null ? '—' : [row.currency,row.amount].join(' ')}</td>
                <td><span className={`badge ${row.decision}`}>{labels[row.decision]}</span></td>
              </tr>)}
                {!filtered.length && <tr><td colSpan={5} className="empty">{pending && !rows.length ? 'Waiting for extracted items.' : 'No items match this view.'}</td></tr>}
              </tbody>
            </table>
          </div>
          <div className="pagination"><span>{filtered.length
            ? `${pageNumber*10+1}–${Math.min((pageNumber+1)*10,filtered.length)} of ${filtered.length} items` : '0 items'}</span>
            <div><button className="icon" aria-label="Previous page" disabled={!pageNumber} onClick={() => setPage(pageNumber-1)}><ArrowLeft size={16}/></button>
              <button className="icon" aria-label="Next page" disabled={pageNumber+1>=pageCount} onClick={() => setPage(pageNumber+1)}><ArrowRight size={16}/></button></div>
          </div>
        </section>
        <aside className="panel evidence" id="evidence-panel">
          <div className="tabs" aria-label="Evidence tools">
            <button aria-pressed={inspector==='line'} onClick={() => setInspector('line')}><FileText size={15}/> Review line</button>
            <button aria-pressed={inspector==='search'} onClick={() => setInspector('search')}><Search size={15}/> Search sources</button>
          </div>
          <div className="panel-pad">
          {inspector === 'line' ? current ? <>
            <h2>{current.item}</h2><p className="subtle break">{current.filename} · {current.location} · Chunk {current.chunk}</p>
            <blockquote>{current.quote}</blockquote>
            <Link className="button secondary" href={`/inventory?item=${encodeURIComponent(current.item)}&need=${encodeURIComponent(current.quantity)}&unit=${encodeURIComponent(current.unit)}`}>Plan purchase for this line</Link>
            {current.amount === null && <p className="unpriced"><CircleAlert size={15}/> Missing a rate or explicit currency.</p>}
            <form className="review-form" onSubmit={saveReview}>
              <label>Review decision<select value={draft.decision} onChange={e => setDraft({...draft,decision:e.target.value as Decision})} disabled={saving}>
                <option value="pending">Pending</option><option value="approved">Approved</option><option value="excluded">Excluded</option>
              </select></label>
              <label>Reviewer note<textarea placeholder="Add a note for the estimate review" value={draft.note} maxLength={500} disabled={saving}
                onChange={e => setDraft({...draft,note:e.target.value})}/></label>
              <button className="button primary wide" disabled={saving || uploading || !!pending || !!retrying}>{saving ? 'Saving…' : 'Save review'}</button>
              {pending > 0 && <p className="subtle">Reviews can be saved once this batch finishes.</p>}
            </form>
          </> : <div className="empty-evidence"><FileText size={24}/><h2>Review source evidence</h2><p>Select a line item to inspect its excerpt and record a decision.</p></div>
          : <><h2>Search source passages</h2><p className="subtle">{local || (connection !== 'live' && connection !== 'local')
            ? 'Find a word or phrase in the batch’s extracted source excerpts.' : 'Search the current batch by meaning across indexed document chunks.'}</p>
            <form className="search-form" onSubmit={searchSources}><input aria-label="Search source passages" value={sourceQuery}
              onChange={e => setSourceQuery(e.target.value)} required maxLength={500} placeholder="e.g. copper cable"/>
              <button className="button primary" disabled={searching || !completed} aria-label="Run source search"><Search size={16}/></button></form>
            <div className="search-hits" aria-live="polite">{searchError ? <p className="error">{searchError}</p> : searching ? <p>Searching…</p>
              : hits?.length ? hits.map((hit,i) => <div key={i}><strong>{hit.filename}</strong><small>{hit.location}</small><blockquote>{hit.body}</blockquote></div>)
              : hits ? <p>No passages found.</p> : null}</div></>}
          </div>
        </aside>
      </div>
    </main>
  </>;
}

function historyReplace(hash: string) {
  window.history.replaceState(window.history.state, '', location.pathname + location.search + hash);
}

function Metric({label,value,detail}: {label:string;value:string;detail:string}) {
  return <section className="panel metric"><p>{label}</p><strong>{value}</strong><small>{detail}</small></section>;
}
