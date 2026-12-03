import type {ComponentProps} from 'react';

export default function Link({href = '/', onClick, ...props}: ComponentProps<'a'>) {
  const destination = new URL(href, location.origin);
  const url = new URL(location.href);
  url.search = destination.search;
  if (destination.pathname === '/inventory') url.searchParams.set('view', 'inventory');
  url.hash = '';
  return <a {...props} href={url.href} onClick={event => {
    onClick?.(event);
    if (event.defaultPrevented) return;
    event.preventDefault();
    history.pushState(null, '', url);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }}/>;
}
