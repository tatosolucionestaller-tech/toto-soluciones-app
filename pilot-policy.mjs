// Strictly local pilot; this branch must never be published as production.
export function pilotConnectionAllowed(location, url, key) {
  if (location?.origin !== 'http://127.0.0.1:4173' || url !== 'http://127.0.0.1:54321') return false;
  // The local Supabase CLI supplies a JWT anon key. Never accept a privileged key.
  try {
    if (typeof key !== 'string' || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(key)) return false;
    const payload = JSON.parse(atob(key.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    return payload.role === 'anon';
  } catch { return false; }
}
export function pilotAuthCallback(location, claim = null) {
  if (location?.origin !== 'http://127.0.0.1:4173') throw Error('Piloto exclusivamente local');
  const target = new URL('/app-real.html', location.origin);
  if (claim !== null) {
    if (!/^[a-zA-Z0-9_-]{40,80}$/.test(claim)) throw Error('Código de vinculación inválido');
    target.searchParams.set('claim', claim);
  }
  return target.href;
}
// A local session must not send synthetic information to external apps.
export function restrictPilotLinks(document) {
  document.addEventListener('click', event => {
    const anchor = event.target?.closest?.('a[href]');
    if (!anchor) return;
    const href = anchor.href || '';
    if (/^(https?:|tel:|mailto:|whatsapp:)/i.test(href) && !href.startsWith('http://127.0.0.1:4173/')) {
      event.preventDefault(); event.stopImmediatePropagation();
    }
  }, true);
}
