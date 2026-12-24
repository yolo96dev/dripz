const securityHeaders = (response, html=false) => {
  const headers = new Headers(response.headers);
  headers.set('X-Content-Type-Options','nosniff');
  headers.set('Referrer-Policy','no-referrer');
  headers.set('X-Frame-Options','DENY');
  headers.set('Content-Security-Policy',"frame-ancestors 'none'; base-uri 'self'; object-src 'none'");
  headers.set('Permissions-Policy','camera=(), microphone=(), geolocation=()');
  if(html)headers.set('Cache-Control','no-cache, must-revalidate');
  return new Response(response.body,{status:response.status,statusText:response.statusText,headers});
};
export default {
  async fetch(request, env) {
    const url=new URL(request.url);
    if(request.method!=='GET'&&request.method!=='HEAD')return securityHeaders(new Response('Method not allowed',{status:405,headers:{Allow:'GET, HEAD'}}));
    // The static Worker is not a game, bot, or privileged RPC gateway.
    if(url.pathname==='/api'||url.pathname.startsWith('/api/'))return securityHeaders(new Response('Not found',{status:404}));
    const asset=await env.ASSETS.fetch(request);
    if(asset.status!==404)return securityHeaders(asset,(asset.headers.get('Content-Type')||'').includes('text/html'));
    if(request.method!=='GET'||!(request.headers.get('Accept')||'').includes('text/html')||/\.[a-z0-9]{1,10}$/i.test(url.pathname))return securityHeaders(asset);
    const index=new URL('/index.html',url);
    return securityHeaders(await env.ASSETS.fetch(new Request(index,{method:'GET',headers:request.headers})),true);
  },
};
