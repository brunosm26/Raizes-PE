import { parentPort } from "node:worker_threads";
import { pontuarProduto } from "./rankingRecomendacao";
import type { PreferenciasRanking } from "./rankingRecomendacao";
import type { ProdutoComArtesao } from "../types/dominio";

// Colunas compactas: não copiar fotos, descrições ou outros dados de exibição.
export type LoteCompacto = [string[], ProdutoComArtesao["tecnica"][], string[], string[],
  number[], number[]];
export type TrabalhoRanking = [LoteCompacto, PreferenciasRanking, number];

parentPort?.on("message", ([[ids, tecnicas, regioes, datas, medias, quantidades],
    contexto, limite]: TrabalhoRanking) => {
  const pontuados = ids.map((id, i) => {
    const p = { id, tecnica: tecnicas[i]!, artesaoRegiao: regioes[i]!, dataCadastro: datas[i]! };
    const { score, motivo, criterio } = pontuarProduto(p, medias[i]!, quantidades[i]!, contexto);
    return { id, score, motivo, criterio };
  });
  parentPort!.postMessage(pontuados.sort((a, b) => b.score - a.score).slice(0, limite));
});
