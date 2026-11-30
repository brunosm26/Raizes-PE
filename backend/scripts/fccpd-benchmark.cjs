const assert = require("node:assert/strict");
const os = require("node:os");
const { performance } = require("node:perf_hooks");
const { rankearRecomendacoes } = require("../dist/services/rankingRecomendacao.js");
const { PoolRanking, rankearEmProducao } = require("../dist/services/rankingParalelo.js");

function dados(n, historico = true) {
  const tecnicas = ["Cerâmica", "Palha", "Madeira", "Bordado"];
  const regioes = ["Recife", "Agreste", "Zona da Mata"];
  const produtos = Array.from({ length: n }, (_, i) => ({
    id: String(i), nome: "Peça " + i, estoqueQtd: i % 7 === 0 ? 0 : 3,
    artesaoId: "art-" + (i % 100), artesaoUsuarioId: "usr-" + (i % 100),
    descricao: "Peça artesanal produzida em Pernambuco.", categoria: "Decoração",
    preco: 30 + (i % 100), imagemUrl: "/pecas/" + i + ".webp",
    artesaoNome: "Artesão " + (i % 100),
    tecnica: tecnicas[i % 4], artesaoRegiao: regioes[i % 3],
    dataCadastro: i % 2 ? "2025-06-20" : "2024-11-28",
  }));
  return {
    produtos,
    avaliacoes: produtos.filter((_, i) => i % 5 === 0).map(({ id }, i) => ({
      produtoId: id, media: 4 + (i % 6) / 5, qtd: i % 13 + 1,
    })),
    comprados: historico ? [{ produtoId: "1", quantidade: 2 }, { produtoId: "2", quantidade: 1 }] : [],
  };
}

async function medir(fn) {
  const inicio = performance.now();
  await fn();
  return performance.now() - inicio;
}

function mediana(amostras) {
  const ordenadas = [...amostras].sort((a, b) => a - b);
  const i = Math.floor(ordenadas.length / 2);
  return ordenadas.length % 2 ? ordenadas[i] : (ordenadas[i - 1] + ordenadas[i]) / 2;
}

async function main() {
  const pool = new PoolRanking();
  try {
    for (const historico of [true, false]) {
      for (const n of [0, 1, 3, 127]) {
        const entrada = dados(n, historico);
        for (const limite of [1, 4, 20, 200]) {
          assert.deepEqual(await pool.rankear(entrada, limite), rankearRecomendacoes(entrada, limite));
        }
      }
    }
    const empatados = dados(25, false);
    Object.assign(empatados, { avaliacoes: [], produtos: empatados.produtos.map(
      (p) => ({ ...p, estoqueQtd: 1, dataCadastro: "2024-01-01" })
    ) });
    assert.deepEqual(await pool.rankear(empatados, 10), rankearRecomendacoes(empatados, 10));
    process.env.RANKING_PARALELO_MINIMO = "1";
    assert.deepEqual(await rankearEmProducao(empatados, 10), rankearRecomendacoes(empatados, 10));
    console.log("Equivalência: estoque, histórico, visitante, entradas pequenas e empates OK.");
    if (process.argv.includes("--somente-testes")) return;

    const repeticoes = Number(process.env.FCCPD_REPETICOES ?? 11);
    assert(Number.isInteger(repeticoes) && repeticoes >= 3);
    const cenarios = (process.env.FCCPD_CATALOGOS ?? "100,10000,100000,300000").split(",").map(Number);
    assert(cenarios.every((n) => Number.isInteger(n) && n > 0));
    console.log(JSON.stringify({
      node: process.version, os: os.platform(), release: os.release(), arch: os.arch(),
      cpu: os.cpus()[0]?.model, cpusDisponiveis: os.availableParallelism(),
      workers: Math.min(4, os.availableParallelism()), repeticoes, aquecimento: 3,
    }));
    console.log("produtos,sequent_mediana_ms,paralelo_mediana_ms,speedup,sequent_amostras_ms,paralelo_amostras_ms");
    for (const n of cenarios) {
      const entrada = dados(n);
      const seq = () => rankearRecomendacoes(entrada, 20);
      const par = () => pool.rankear(entrada, 20);
      assert.deepEqual(await par(), seq());
      for (let i = 0; i < 3; i++) { await seq(); await par(); }
      const s = [], p = [];
      for (let i = 0; i < repeticoes; i++) {
        if (i % 2) { p.push(await medir(par)); s.push(await medir(seq)); }
        else { s.push(await medir(seq)); p.push(await medir(par)); }
      }
      console.log([n, mediana(s).toFixed(3), mediana(p).toFixed(3),
        (mediana(s) / mediana(p)).toFixed(3), s.map((x) => x.toFixed(3)).join(";"),
        p.map((x) => x.toFixed(3)).join(";")].join(","));
    }
  } finally { await pool.fechar(); }
}
main().catch((erro) => { console.error(erro); process.exitCode = 1; });
