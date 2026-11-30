// Uso: node scripts/fccpd-evidencia-http.cjs
const site = process.env.FCCPD_SITE ?? "https://raizes-pe-gules.vercel.app";
const api = process.env.FCCPD_API ?? "https://raizes-pe-api.onrender.com";

async function ler(base, rota) {
  const url = new URL(rota, base);
  const resp = await fetch(url, { signal: AbortSignal.timeout(50_000) });
  const dados = await resp.json();
  const cache = resp.headers.get("x-cache");
  const corpo = rota.includes("/produtos")
    ? { chaves: Object.keys(dados), quantidade: Array.isArray(dados) ? dados.length :
      Array.isArray(dados.dados) ? dados.dados.length : Array.isArray(dados.produtos) ? dados.produtos.length : null }
    : { ok: dados.ok };
  console.log(JSON.stringify({ url: url.href, status: resp.status, cache, corpo }));
  if (!resp.ok) throw new Error(`HTTP ${resp.status} em ${rota}`);
  if (rota.includes("saude") && dados.ok !== true) throw new Error(`Saúde não confirmada em ${rota}`);
}

(async () => {
  console.log(new Date().toISOString());
  let falhas = 0;
  for (const [base, rota] of [[api, "/api/saude"], [site, "/api/saude"],
    [site, "/api/saude-bd"], [site, "/api/produtos"]]) {
    try { await ler(base, rota); }
    catch (erro) { console.error(`${base}${rota}: ${erro.message}`); falhas++; }
  }
  if (falhas) process.exitCode = 1;
})();
