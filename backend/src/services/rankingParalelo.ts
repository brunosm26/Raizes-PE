import { availableParallelism } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { prepararRanking, rankearRecomendacoes } from "./rankingRecomendacao";
import type { EntradaRecomendacao, ProdutoRecomendado } from "./rankingRecomendacao";
import type { LoteCompacto, TrabalhoRanking } from "./rankingWorker";

type Pontuado = Pick<ProdutoRecomendado, "id" | "score" | "motivo" | "criterio">;

export class PoolRanking {
  private workers: Worker[] = [];
  private ocupado = false;

  constructor(private quantidade = Math.min(4, availableParallelism())) {}

  async fechar() {
    const workers = this.workers.splice(0);
    await Promise.all(workers.map((worker) => worker.terminate()));
  }

  async rankear(entrada: EntradaRecomendacao, limite: number): Promise<ProdutoRecomendado[]> {
    if (this.ocupado || this.quantidade < 2 || entrada.produtos.length < 2 ||
        !Number.isInteger(limite) || limite < 1) {
      return rankearRecomendacoes(entrada, limite);
    }
    this.ocupado = true;
    try {
      const { avaliacaoPorProduto, porId, ...contexto } = prepararRanking(entrada);
      if (porId.size !== entrada.produtos.length) return rankearRecomendacoes(entrada, limite);
      const tamanho = Math.ceil(entrada.produtos.length / this.quantidade);
      const total = Math.ceil(entrada.produtos.length / tamanho);
      // Cria os workers antes de despachar qualquer Promise.
      for (let i = this.workers.length; i < total; i++) {
        const worker = new Worker(join(__dirname, "rankingWorker.js"));
        worker.on("error", () => { /* A tarefa ativa recebe a falha abaixo. */ });
        this.workers.push(worker);
      }
      const tarefas: Promise<ProdutoRecomendado[]>[] = [];
      for (let inicio = 0; inicio < entrada.produtos.length; inicio += tamanho) {
        const atual = this.workers[tarefas.length]!;
        const lote = entrada.produtos.slice(inicio, inicio + tamanho);
        tarefas.push(new Promise((resolve, reject) => {
          const limpar = () => {
            clearTimeout(timer);
            atual.off("message", sucesso);
            atual.off("error", falha);
            atual.off("exit", saiu);
            atual.unref();
          };
          const sucesso = (resultado: Pontuado[]) => {
            limpar();
            resolve(resultado.map((item) => ({ ...porId.get(item.id)!, ...item })));
          };
          const falha = (erro: Error) => { limpar(); reject(erro); };
          const saiu = (codigo: number) => falha(new Error(`Worker encerrou: ${codigo}`));
          const timer = setTimeout(() => falha(new Error("Tempo limite do worker")), 30_000);
          atual.ref();
          atual.once("message", sucesso);
          atual.once("error", falha);
          atual.once("exit", saiu);
          try {
            const colunas: LoteCompacto = [[], [], [], [], [], []];
            for (const p of lote) {
              if (!(p.estoqueQtd > 0)) continue;
              const av = avaliacaoPorProduto.get(p.id);
              colunas[0].push(p.id);
              colunas[1].push(p.tecnica);
              colunas[2].push(p.artesaoRegiao);
              colunas[3].push(p.dataCadastro);
              colunas[4].push(av?.media ?? 4);
              colunas[5].push(av?.qtd ?? 0);
            }
            const trabalho: TrabalhoRanking = [colunas, contexto, limite];
            atual.postMessage(trabalho);
          } catch (erro) {
            falha(erro instanceof Error ? erro : new Error(String(erro)));
          }
        }));
      }
      // Promise.all preserva a ordem dos lotes. O sort estável preserva os empates.
      return (await Promise.all(tarefas)).flat().sort((a, b) => b.score - a.score).slice(0, limite);
    } catch (erro) {
      await this.fechar();
      throw erro;
    } finally {
      this.ocupado = false;
    }
  }
}

const pool = new PoolRanking();

export async function rankearEmProducao(entrada: EntradaRecomendacao, limite: number) {
  // Opt-in: os workers usam o .js compilado (npm run build && npm start).
  const minimo = Number(process.env.RANKING_PARALELO_MINIMO);
  if (Number.isSafeInteger(minimo) && minimo > 0 && entrada.produtos.length >= minimo) {
    try {
      return await pool.rankear(entrada, limite);
    } catch (erro) {
      console.warn("Ranking paralelo indisponível; usando o sequencial", erro);
    }
  }
  return rankearRecomendacoes(entrada, limite);
}
