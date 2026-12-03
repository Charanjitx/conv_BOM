import {useEffect, useState} from 'react';
import {createRoot} from 'react-dom/client';
import Workspace from '../app/page';
import Inventory from '../app/inventory/page';
import '../app/globals.css';

type Result = {id:string; status:number; body:unknown};
type Job = {id:string; method:string; path:string; body:unknown;
  resolve:(result:Response) => void; reject:(error:Error) => void};
const jobs: Job[] = [];
let current: Job | undefined;
let ready = false;
let timeout: ReturnType<typeof setTimeout>;

function send(type:string, properties:Record<string,unknown> = {}) {
  window.parent.postMessage({isStreamlitMessage:true,type,...properties}, location.origin);
}
function runNext() {
  if (current || !ready) return;
  current = jobs.shift();
  if (!current) return;
  const {id, method, path, body} = current;
  send('streamlit:setComponentValue', {dataType:'json',value:{id,method,path,body}});
  timeout = setTimeout(() => {
    current?.reject(new Error('The Streamlit session did not respond. Reload to reconnect.'));
    current = undefined;
    runNext();
  }, 90_000);
}
window.addEventListener('message', event => {
  if (event.source !== window.parent || event.origin !== location.origin || event.data?.type !== 'streamlit:render') return;
  ready = true;
  const result = event.data.args?.reply as Result | undefined;
  if (current && result?.id === current.id) {
    clearTimeout(timeout);
    current.resolve(new Response(JSON.stringify(result.body), {status:result.status,headers:{'Content-Type':'application/json'}}));
    current = undefined;
  }
  runNext();
});

const browserFetch = window.fetch.bind(window);
window.fetch = async (resource, init) => {
  if (typeof resource !== 'string' || !resource.startsWith('/api/estimator/')) return browserFetch(resource, init);
  let body: unknown = init?.body;
  if (body instanceof FormData) {
    const files = body.getAll('files').filter((value): value is File => value instanceof File);
    if (files.length > 10 || files.some(file => file.size > 8_000_000)) {
      return Response.json({detail:'Use up to 10 files, each no larger than 8 MB.'}, {status:400});
    }
    body = await Promise.all(files.map(file => new Promise((resolve,reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve({name:file.name, data:String(reader.result).split(',',2)[1]});
      reader.onerror = () => reject(new Error('Could not read ' + file.name));
      reader.readAsDataURL(file);
    })));
  } else if (typeof body === 'string') {
    body = JSON.parse(body);
  }
  return new Promise((resolve,reject) => {
    jobs.push({id:crypto.randomUUID(),method:init?.method || 'GET',path:resource.slice('/api/estimator'.length),body:body ?? null,resolve,reject});
    runNext();
  });
};

function App() {
  const view = () => new URLSearchParams(location.search).get('view');
  const [currentView, setView] = useState(view);
  useEffect(() => {
    const update = () => setView(view());
    window.addEventListener('popstate', update);
    return () => window.removeEventListener('popstate', update);
  }, []);
  return currentView === 'inventory' ? <Inventory/> : <Workspace/>;
}

const root = document.getElementById('root')!;
new ResizeObserver(() => send('streamlit:setFrameHeight',{height:Math.ceil(root.getBoundingClientRect().height)})).observe(root);
send('streamlit:componentReady',{apiVersion:1});
createRoot(root).render(<App/>);
