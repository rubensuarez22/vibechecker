// Primer módulo que se ejecuta: quita `key` de la barra de direcciones antes de nada más.
// La llave nunca se guarda en JS: el servidor ya dejó la cookie HttpOnly `vc_key_<puerto>`.
const url = new URL(window.location.href);
if (url.searchParams.has('key')) {
  url.searchParams.delete('key');
  history.replaceState(history.state, '', `${url.pathname}${url.search}${url.hash}`);
}
