# Módulo de IA: documento final (recomendação)

Documento final do módulo de IA do Raízes PE (PI4-155, revisado na entrega final da U2 e conferido contra o código na PI4-165). Na aplicação publicada, a recomendação é o motor integrado à API Express e ao PostgreSQL/Neon (`GET /api/recomendacoes`); o serviço BentoML de `ia/` é o artefato complementar de experimentação offline da disciplina de IA. Descreve o que existe hoje no repositório: objetivo, dados, regras dos dois motores de recomendação, métricas do baseline e como o módulo se integra à aplicação. O ponto de partida foram [`BASELINE_IA.md`](BASELINE_IA.md) (entrega da Unidade 1) e [`ia/README.md`](../ia/README.md) (mockup executável da AV2). Onde os dois divergem do código atual, vale este documento.

## 1. Objetivo

Ajudar o comprador a descobrir peças de artesanato de Pernambuco alinhadas ao que ele já aprecia ou ao que a comunidade mais valoriza, de forma **explicável** (cada item traz o motivo) e **reproduzível** (regras determinísticas, sem modelo treinado). O módulo é uma linha de base (*baseline*): serve de referência para evoluções futuras, como filtragem colaborativa.

## 2. Visão geral: dois componentes

| | Motor do app | Serviço BentoML (mockup da AV2) |
|---|---|---|
| **Onde está** | `backend/src/services/rankingRecomendacao.ts` e `recomendacaoService.ts` (Express). Há uma cópia da regra em `lib/rankingRecomendacao.ts`, usada pelas rotas `app/api` do Next, que só respondem sem `API_URL` (fallback) | `ia/` (`servico.py`, `motor_recomendacao.py`, `avaliar_baseline.py`, `log_acessos.py`, `resumir_acessos.py`) |
| **Linguagem** | TypeScript | Python (BentoML) |
| **Dados** | PostgreSQL no Neon, pelos repositories | catálogo sintético em `ia/dados/catalogo_sintetico.json` |
| **Entrada** | o comprador logado (pela sessão) e `limite` | um produto de referência (`produto_id`) ou um filtro de `tecnica` e/ou `regiao`, e `limite` |
| **Estratégia** | histórico de compras do comprador, com *cold start* | técnica e região do produto, popularidade, *cold start* e diversificação |
| **Quem chama** | o front, na vitrine | ninguém no app hoje: roda à parte, na porta 3001 |
| **Publicado** | sim, junto da API no Render | não |

Os dois motores seguem as mesmas ideias (só produtos com estoque, ordenação por popularidade e qualidade, *cold start*, motivo ou critério em cada item), mas **as regras não são idênticas**. As seções 4 e 5 descrevem cada uma.

### Onde cada coisa roda

Conferido no código na revisão da PI4-165. Só as duas primeiras linhas são caminho de produção.

| Arquivo | Linguagem | Papel | Quando roda |
|---|---|---|---|
| `backend/src/services/rankingRecomendacao.ts` | TypeScript | Regra de pontuação (pura, sem banco) | **Produção:** toda chamada a `GET /api/recomendacoes` na API Express, inclusive a do site publicado, que chega pelo proxy do Next (`API_URL`) |
| `backend/src/services/recomendacaoService.ts` | TypeScript | Lê produtos, avaliações e compras pelos repositories e chama a regra | **Produção**, junto com a linha acima. Também é chamado pelo worker da fila depois do checkout (`filaAssincronaService.ts`), que deixa a lista do comprador no cache |
| `lib/rankingRecomendacao.ts` | TypeScript | Cópia da mesma regra, com os pesos em constantes nomeadas (refatoração da [`analise-code-smell-pedro.md`](analise-code-smell-pedro.md)). Mesmo comportamento da do backend | Só no fallback do Next, sem `API_URL` (rota `app/api/recomendacoes/route.ts`, por `lib/motorRecomendacao.ts`, e o worker de `lib/servidor/processamentoAssincrono.ts`). É também a que `tests/recomendacao.test.mjs` testa |
| `lib/motorRecomendacao.ts` | TypeScript | Lê o banco com `pg` e chama a cópia acima | Só no fallback do Next |
| `ia/motor_recomendacao.py` e `ia/servico.py` | Python (BentoML) | Motor da AV1 e serviço da AV2, com catálogo sintético | Só quando alguém sobe o serviço à mão (`bentoml serve`, porta 3001). Nenhuma tela e nenhuma rota do app o chamam |
| `ia/avaliar_baseline.py` | Python | Métricas do baseline sobre o catálogo sintético | Comando manual (seção 6) |
| `ia/log_acessos.py` e `ia/resumir_acessos.py` | Python | Log JSON Lines das consultas do serviço BentoML e o resumo dele | O log, com o serviço BentoML no ar; o resumo, por comando manual |

## 3. Dados

### Motor do app (banco real)

Lê do esquema `origem` do Neon, pelos repositories do backend:

- **Produtos** com os dados do artesão (nome, região de origem), com o estoque atual.
- **Avaliações**: média e quantidade por produto (`avaliacaoRepository.resumirPorProduto`).
- **Compras do comprador**: quantidade por produto, somando os itens dos pedidos dele, de qualquer status (um pedido ainda `pendente` já conta), pelo `pedidoRepository.somarCompradosPorProduto`. Visitante e perfis que não são comprador não têm histórico.

O modelo de dados está em [`dicionario-de-dados.md`](dicionario-de-dados.md).

### Serviço BentoML (catálogo sintético)

`ia/dados/catalogo_sintetico.json`: 7 artesãos, 12 produtos, 20 itens de pedido e 18 avaliações, em 6 técnicas (Cerâmica, Madeira, Palha, Renda e Bordado, Têxtil, Xilogravura) e 5 regiões. O produto `p10` está **sem estoque de propósito**, para testar o filtro, então 11 produtos são elegíveis. A popularidade de um produto é `unidades vendidas + nota média`.

## 4. Regras do motor do app

Entrada: produtos, resumo de avaliações e compras do comprador. Saída: até `limite` itens (padrão 4; fora de 1 a 20 é ajustado ao mais próximo, e texto não numérico usa o padrão), do maior para o menor *score*, cada um com `motivo`, `score` e `criterio`.

1. **Estoque.** Só entram produtos com `estoqueQtd > 0`.
2. **Pontuação base.** `nota média × 10 + quantidade de avaliações × 2`. Produto sem avaliação usa nota 4,0 e quantidade 0.
3. **Novidade.** +5 quando a diferença entre a data de referência fixa `2025-06-30` e a data de cadastro é menor que 30 dias. A diferença negativa vira zero, então ganham o bônus os produtos cadastrados de `2025-06-01` em diante, **inclusive todos os cadastrados pelo site depois de 30/06/2025** (veja a seção 10). Na carga `db/05`, ganham o bônus os cinco produtos cadastrados em junho de 2025 (Vaso, Renda, Cesto, Jarro e Manta); o Tapete (20/05) e a Escultura (11/05) ficam sem ele.
4. **Comprador com histórico.** Aplica no máximo um destes bônus por produto, nesta ordem de prioridade:
   - **técnica** já comprada: `+40 + 10 × unidades compradas dessa técnica`, critério `historico_tecnica`, motivo "Inspirado no seu apreço por {técnica}";
   - senão, **região** já comprada: `+25`, critério `historico_regiao`, motivo "Tradição de {região}, de onde você já comprou";
   - senão, **nota alta** (média ≥ 4,5 e ao menos uma avaliação): `+15`, critério `popularidade`, motivo "Alta recomendação da comunidade ({nota} ★)";
   - senão, nenhum bônus: critério `popularidade` e motivo fixo "Destaque do artesanato pernambucano".

   Se o comprador **já comprou aquele produto**, o *score* cai 50, para favorecer novas descobertas.
5. ***Cold start*** (visitante, ou comprador sem compras): média ≥ 4,5 com ao menos uma avaliação ganha `+20` (critério `popularidade`, motivo "Mais bem avaliados ({nota} ★)"); os demais ficam com critério `novidade` e motivo "Peça artesanal autêntica de {região}". O critério `novidade` aqui quer dizer "sem nota alta", não "produto novo": um produto antigo sem avaliação também cai nele.
6. **Ordenação** por *score* decrescente e corte em `limite`. **Empate:** a ordenação é estável, então vale a ordem em que o repositório devolve os produtos (`data_cadastro` mais recente primeiro, depois o nome).

A nota no motivo sai com uma casa decimal e ponto (por exemplo, "4.5 ★"). A média 4,5 já conta como nota alta.

Critérios possíveis: `historico_tecnica`, `historico_regiao`, `popularidade` e `novidade`. Compras de produtos que não estão no catálogo não contam como histórico.

## 5. Regras do serviço BentoML

Entrada: `produto_id`, ou `tecnica` e/ou `regiao`, mais `limite` (1 a 20, padrão 5). Com `produto_id`, ele manda e os filtros são ignorados.

1. **Pool de candidatos:** produtos com estoque da mesma técnica ou da mesma região do alvo (o produto de referência não é recomendado a si mesmo).
2. **Ordenação** do pool por popularidade (vendas + nota média). Empate: cadastro mais recente, depois o id.
3. ***Cold start*:** se o pool não preenche as vagas, completa com os mais populares da base geral (`estrategia_aplicada: cold_start`).
4. **Diversificação:** 30% da lista (arredondado para cima) fica reservada para os produtos menos populares que ainda não entraram, com critério `diversificacao`.
5. **Saída:** `produto_referencia_id`, `filtro_aplicado`, `estrategia_aplicada` (`tecnica_regiao_popularidade` ou `cold_start`) e a lista `recomendacoes`, cada item com `produto_id`, `nome`, `tecnica`, `preco` e `criterio` (`mesma_tecnica`, `mesma_regiao`, `popularidade` ou `diversificacao`).
6. **Erros:** 400 (`parametros_insuficientes` ou `limite_invalido`), 404 (`produto_nao_encontrado`) e 500 (`erro_interno`), sempre como `{"erro": "...", "mensagem": "..."}`.

7. **Registro das consultas (AV2, PR #71):** quando a chamada chega pelo serviço, as funções `buscar_produto_por_id` e `listar_produtos_disponiveis` gravam uma linha por consulta em `ia/logs/acessos.jsonl` (ou no caminho da variável `RAIZES_IA_LOG`), e `ia/resumir_acessos.py` resume chamadas, erros e frequência por produto. O `avaliar_baseline.py` chama o motor sem origem e não grava nesse log. A pasta `ia/logs/` fica fora do Git.

A tabela RF-01 a RF-08 da AV1 e os casos de teste para copiar e colar estão em [`ia/README.md`](../ia/README.md).

## 6. Métricas do baseline

`python ia/avaliar_baseline.py` (a partir da raiz, com o ambiente do `ia/requirements.txt`) simula **uma recomendação para cada produto do catálogo sintético**, com o limite padrão, e grava o resultado em `ia/resultados/metricas_baseline.json`. Não há tráfego real no mockup, então o lote é simulado.

| Métrica | Valor | Como é calculada |
|---|---|---|
| Chamadas simuladas | 12 | uma por produto do catálogo |
| Itens recomendados | 60 | 12 chamadas × 5 itens |
| Taxa de *cold start* | 66,7% | 8 das 12 chamadas completaram a lista com os mais populares da base |
| Cobertura do catálogo | 90,9% | produtos elegíveis que aparecem em alguma recomendação (10 de 11; só a Escultura em Madeira, `p3`, nunca aparece) |
| Diversificação efetiva | 40,0% | itens de critério `diversificacao` sobre o total (2 por chamada, 24 de 60) |

São métricas de **cobertura e comportamento do baseline**, não de acerto: não existe uma base de verdade (cliques ou compras posteriores) para medir *precision* ou *recall*. O script **não calcula** Precision@K, Recall@K, NDCG nem Hit Rate; o [`BASELINE_IA.md`](BASELINE_IA.md) (seção 8) só as listava como plano para a Unidade 2. As 8 chamadas em cold start são as que usam como referência `p2`, `p3`, `p4`, `p5`, `p7`, `p9`, `p10` e `p12`; o lote inclui o `p10`, sem estoque, como produto de referência.

Os valores da tabela foram reexecutados na revisão da PI4-165 (30/11/2026, Python 3.13.2, `bentoml` 1.4.40), e o `ia/resultados/metricas_baseline.json` gerado ficou idêntico ao versionado.

### Reproduzir os resultados do zero

Na raiz de um clone novo, com Python 3.10 ou superior:

```bash
python -m venv .venv
./.venv/bin/python -m pip install -r ia/requirements.txt     # Windows: .\.venv\Scripts\python.exe
./.venv/bin/python -m unittest discover -s ia                # 1 teste (log de acessos), "OK"
./.venv/bin/python ia/avaliar_baseline.py                    # tabela acima e ia/resultados/metricas_baseline.json
git diff --exit-code ia/resultados/metricas_baseline.json    # sem saída: o resultado bate com o versionado
```

No Windows, o console pode mostrar os acentos trocados; defina `PYTHONUTF8=1` antes do comando para ver o texto certo (os números não mudam). Na última linha, o script mostra o caminho com o separador do sistema (`resultados\metricas_baseline.json` no Windows). Os testes HTTP do serviço (sobe com `bentoml serve`) estão em [`ia/README.md`](../ia/README.md), e os do motor do app, na seção 8.

## 7. Como se integra à aplicação

```text
Vitrine (components/SecaoRecomendados.tsx)
   → GET /api/recomendacoes?limite=4        (pelo domínio da Vercel)
   → rewrite do Next para a API Express     (Render)
   → recomendacaoController → recomendacaoService → repositories → Neon
   → rankingRecomendacao (regra pura, sem banco)
   ↳ cache em memória (TTL + invalidação; header X-Cache)
```

- O **comprador vem da sessão** (cookie `raizes_sessao`), nunca da URL. Comprador logado recebe recomendações pelo histórico; visitante e outros perfis recebem o *cold start*.
- Resposta 200: `{ "sucesso": true, "origem": "baseline_ia_v1", "compradorId": <id ou null>, "total": n, "dados": [...] }`. Cada item de `dados` traz os campos do produto com o artesão (`id`, `nome`, `descricao`, `tecnica`, `categoria`, `preco`, `estoqueQtd`, `dataCadastro`, `artesaoNome`, `artesaoRegiao`, `imagemUrl`, entre outros) mais `motivo`, `score` e `criterio`.
- O front mostra o `motivo` em cada card (💡) e permite adicionar ao carrinho.
- A regra de pontuação (`rankingRecomendacao`) não depende do banco: quem monta a entrada é o service, e é por isso que ela é testada sem Neon.
- O **serviço BentoML é independente**: sobe na porta 3001 para não colidir com o Next (3000) e não é chamado pelo app. Ele demonstra o módulo especificado na AV1 com dados sintéticos.

## 8. Testes

- **Regra do app, no backend:** `backend/test/rankingRecomendacao.test.ts` (estoque, limite, *cold start*, histórico por técnica, região e comunidade, penalidade de repetição, compra fora do catálogo, explicabilidade, entrada não alterada). Roda com `npm test` em `backend/`.
- **Regra do app, no front:** `tests/recomendacao.test.mjs`, com os cenários da baseline (estoque, limite, personalização por técnica, repetição, *cold start*, explicabilidade). Roda com `npm test` na raiz.
- **Rota com o banco, no backend:** `backend/test/catalogoAuthPainel.test.ts` ("recomendações: visitante recebe cold start, comprador recebe pela sessão") e `backend/test/cacheCatalogoBanco.test.ts` (cache das recomendações). Só rodam com `TEST_DATABASE_URL` apontando para um banco **descartável** ([`backend/README.md`](../backend/README.md), seção de testes); sem ela, aparecem como pulados.
- **Serviço BentoML:** os 6 casos de [`ia/README.md`](../ia/README.md), com o comando exato e o resultado esperado, e o teste de unidade do log (`ia/test_acessos.py`), que roda com `python -m unittest discover -s ia` na raiz.

### Casos de teste com saída obtida (PI4-156)

Reexecutados na revisão da PI4-165, em 30/11/2026, num clone novo da `main`. Os casos 1 a 4 usam a carga de demonstração (`db/05`) num PostgreSQL descartável em Docker, com as migrations do Prisma e as cargas `05` e `07`, chamando `GET /api/recomendacoes` na API Express (`limite=4`, cache desligado). A regra pura, sobre o recorte da mesma carga em `tests/fixtures/cargaDemo.mjs`, deu as mesmas listas e os mesmos *scores*. Nomes encurtados por `pN`, o número final do UUID da carga.

| # | Entrada | Saída esperada (regra da seção 4) | Saída obtida |
|---|---|---|---|
| 1 | Visitante (sem cookie), `limite=4` | *Cold start*: nota ≥ 4,5 primeiro, com `popularidade`; o resto com `novidade`; `compradorId: null` | `p4` Renda 79 `popularidade` "Mais bem avaliados (5.0 ★)"; `p1` Vaso 74 `popularidade` "(4.5 ★)"; `p6` Jarro 47 `novidade`; `p7` Manta 45 `novidade`. `compradorId: null`. O mesmo para a sessão do admin (outro perfil) |
| 2 | Sessão da compradora Ana Beatriz (comprou o Vaso, Cerâmica, e o Tapete, Têxtil), `limite=4` | Técnicas compradas no topo com `historico_tecnica`; o Vaso, já comprado, perde 50 | `p6` Jarro 97 `historico_tecnica` "Inspirado no seu apreço por Cerâmica"; `p7` Manta 95 `historico_tecnica` (Têxtil); `p4` Renda 74 `popularidade` "Alta recomendação da comunidade (5.0 ★)"; `p1` Vaso 54 `historico_tecnica` (104 − 50) |
| 3 | Sessão do comprador Carlos Andrade (comprou Renda, Cesto e Jarro), `limite=4` | Cerâmica e Renda com `historico_tecnica`; Renda e Jarro, já comprados, perdem 50; sem bônus, motivo fixo | `p1` Vaso 104 `historico_tecnica`; `p4` Renda 59 `historico_tecnica`; `p6` Jarro 47 `historico_tecnica`; `p7` Manta 45 `popularidade` "Destaque do artesanato pernambucano" |
| 4 | Visitante, `limite=20`, com o estoque da Renda (`p4`) zerado no banco descartável | A Renda some, mesmo sendo a mais bem avaliada | 6 itens: `p1` 74, `p6` 47, `p7` 45, `p5` 45, `p2` 42, `p3` 40. A Renda não aparece. O empate em 45 sai pela data de cadastro (Manta, 20/06, antes do Cesto, 15/06) |
| 5 | Serviço BentoML, `GET /api/recomendacoes?produto_id=p1&limite=3` (catálogo sintético) | Duas peças de cerâmica e uma vaga de diversificação | `p8` `mesma_tecnica`, `p6` `mesma_tecnica`, `p4` `diversificacao`, estratégia `tecnica_regiao_popularidade`. Igual ao Teste 1 do [`ia/README.md`](../ia/README.md), assim como os Testes 2 a 5 de lá |

Também conferido: `limite=abc` usa o padrão (4 itens) e `limite=0` vira 1. Como reproduzir: casos 1 a 4, com o banco descartável do [guia de desenvolvimento](desenvolvimento.md#banco-local-em-docker) e um login de comprador do [README](../README.md#logins-de-demonstração), pela vitrine ou pelo Swagger; o caso 5, com os comandos do `ia/README.md`. Os testes automatizados que cobrem as mesmas regras sem banco são os dois primeiros itens desta seção.

> O relatório de casos de teste do PI4-156 escrito por Caio Gilles (`docs/CASOS_TESTE_IA_W14.md`) está só no PR #19, ainda aberto, e não chegou à `main`. A tabela acima registra os resultados com o código atual.

## 9. Integração com os dados do Neon

### Motor do app: já usa o banco real

A recomendação publicada lê do esquema `origem` do Neon a cada chamada, por três consultas feitas em paralelo pelos repositories (duas, para visitante, que não tem histórico):

| Consulta | Repositório | Tabelas |
|---|---|---|
| Produtos com o artesão | `produtoRepository.listar` | `origem.produto`, `origem.artesao`, `origem.usuario` |
| Nota média e quantidade de avaliações | `avaliacaoRepository.resumirPorProduto` | `origem.avaliacao` |
| Itens que o comprador já adquiriu | `pedidoRepository.somarCompradosPorProduto` | `origem.pedido`, `origem.item_pedido` |

Com esses dados, a regra pura (`rankingRecomendacao`) calcula o *score* de cada produto e o corte em `limite`. O que o comprador viu, comprou e avaliou no site é o que alimenta a próxima recomendação, sem passo manual.

### Volume de dados hoje

O banco parte do script `db/05_dados_raizes_pe.sql` e cresce com o uso do site (cadastros, produtos e pedidos feitos nos testes entram nele):

| Tabela | Linhas no script de partida |
|---|---|
| `usuario` | 9 |
| `artesao` | 6 |
| `produto` | 7 |
| `pedido` | 3 |
| `item_pedido` | 5 |
| `avaliacao` | 6 |

O catálogo sintético do serviço BentoML é maior que a base real: 7 artesãos, 12 produtos, 20 itens de pedido e 18 avaliações.

### Serviço BentoML: ainda não usa o banco

O serviço da AV2 carrega `ia/dados/catalogo_sintetico.json` na subida e não abre conexão com o Neon. **Essa integração não existe.** O caminho previsto, que não foi implementado:

- trocar `carregar_catalogo()` por uma leitura somente leitura do esquema `origem`, sem mudar `recomendar()`, que só depende da estrutura `Catalogo`;
- a view `origem.vw_popularidade_produto` já entrega `qtd_vendida` e `nota_media` por produto, que são os dois termos da popularidade do serviço (`vendas + nota média`);
- a conexão ficaria em variável de ambiente (`DATABASE_URL`), com um usuário só de leitura.

### Evidência com dados do banco

Com o site e a API publicados, estas chamadas devolvem dados que vêm do Neon:

- `GET /api/saude-bd` na API responde `{"ok":true,"produtos":<n>}`, a contagem de produtos lida do banco: 7 logo depois da carga `db/05` (conferido num banco descartável na PI4-165), e mais à medida que o site cadastra produtos.
- `GET /api/recomendacoes?limite=4`, como visitante, devolve o *cold start* sobre os produtos reais, cada um com `motivo`, `score` e `criterio`.
- A mesma chamada com um comprador logado que já tem pedidos (a vitrine faz isso sozinha) devolve itens com `criterio` `historico_tecnica` ou `historico_regiao`, calculados a partir dos pedidos dele no banco.

Na revisão da PI4-165 não houve acesso ao Neon nem ao site publicado: essas três chamadas foram conferidas só num PostgreSQL descartável com a carga `db/05` (resultados na seção 8).

## 10. Limitações conhecidas

**Pedidas pelo card (PI4-157):**

- **Poucos dados.** São 7 produtos, 3 pedidos e 6 avaliações na partida, todos com estoque (nenhum produto da carga testa o filtro de estoque zero). Com `limite` 4, a lista é mais da metade do catálogo, e a diferença entre "personalizado" e "popular" é pequena: a Ana Beatriz recebe de volta, em 4º lugar, o Vaso que já comprou, mesmo com a penalidade de 50 (caso 2 da seção 8). Não há volume para validar a qualidade da recomendação.
- **Poucas interações reais.** O histórico vem só dos pedidos (3 na carga, mais os que o time fez em testes no site). Não existem cliques, visualizações nem carrinho abandonado registrados para a recomendação.
- ***Cold start*.** Visitante e comprador sem compras recebem o mesmo ranking, por nota. Um produto novo, sem avaliação, entra com nota 4,0 e nenhuma avaliação (pontuação base 40), então fica atrás de produtos bem avaliados até receber as primeiras notas. O bônus de novidade (+5) compensa só em parte e usa uma data de referência fixa (`2025-06-30`). Como a diferença negativa vira zero, **todo produto cadastrado depois dessa data ganha o +5 para sempre**: o bônus deixou de distinguir peças novas das antigas no banco real (comportamento do código, registrado para o time decidir).
- **Sem recomendação colaborativa.** O motor usa só o conteúdo (técnica e região) e a popularidade. Não há "quem comprou isto também comprou aquilo", fatoração de matriz nem *embeddings*.
- **Latência.** Cada chamada ao motor do app consulta o Neon (três consultas, duas para visitante), carrega todos os produtos e recalcula o *score* de tudo. Desde a entrega final da U2, a resposta fica num **cache em memória com TTL** (`CACHE_TTL_SEGUNDOS`, padrão 60 s), com uma entrada por comprador da sessão e `limite` (visitantes dividem a do *cold start*), e é **invalidada na hora** por `POST /api/pedidos`, `PATCH /api/pedidos/:id` e pelas escritas de produto. Depois do checkout, o worker da fila assíncrona já recalcula a lista do comprador, então a próxima leitura sai como `X-Cache: HIT`. O custo do cálculo fica só no `MISS` (detalhes em [`cache.md`](cache.md)). O Render no plano gratuito dorme quando parado, e a primeira chamada depois disso demora. O Render não tem região em São Paulo, e o Neon está em `sa-east-1`, o que soma latência entre a API e o banco. A latência não foi medida de forma sistemática: o Network do navegador mostra o tempo de cada chamada e o header `X-Cache` de cada uma.

**Do desenho atual:**

- **Dois motores com regras diferentes.** O serviço Python não usa o banco e não é chamado pelo app. Unificar os dois, ou ligar o app ao serviço, é uma evolução. O BentoML só roda localmente: não há imagem, `bentofile.yaml` nem serviço publicado.
- **Duas cópias da regra em TypeScript.** `backend/src/services/rankingRecomendacao.ts` (produção) e `lib/rankingRecomendacao.ts` (fallback do Next) têm o mesmo comportamento hoje, mas são arquivos separados: uma mudança de peso precisa ir para os dois. A refatoração de *magic numbers* da [`analise-code-smell-pedro.md`](analise-code-smell-pedro.md) foi feita só na cópia de `lib/`; a do backend ainda usa os números literais.
- **Sem avaliação de acerto.** As métricas medem cobertura e comportamento sobre um lote simulado, não *precision* nem *recall*, porque não há uma base de verdade (cliques ou compras posteriores).
- **Histórico simples.** Só conta compras (técnica e região). Não usa visualizações, carrinho nem preço.
- **Região como texto.** A afinidade de região compara o texto da região do artesão (por exemplo "Alto do Moura, Caruaru"), não uma mesorregião.
- **Popularidade no banco.** Existe a view `origem.vw_popularidade_produto` e o `popularidadeRepository`, mas o ranking do app calcula a nota pelo resumo de avaliações e ainda não usa a view.

## 11. Rastreabilidade

- [`BASELINE_IA.md`](BASELINE_IA.md): documento da Unidade 1 (PI4-26), com a formulação original da baseline.
- [`ia/README.md`](../ia/README.md): mockup BentoML da AV2, tabela RF e casos de teste.
- [`CONTRATO_API.md`](CONTRATO_API.md): contrato das rotas.
- Jira: PI4-155 (este documento), PI4-156 (resultados dos casos de teste, seção 8) e PI4-157 (integração com os dados do Neon e limitações, seções 9 e 10).
- Revisão da PI4-165 (história PI4-41, 30/11/2026): cada afirmação conferida contra o código da `main`, a tabela "Onde cada coisa roda", o passo a passo de reprodução das métricas e a saída obtida dos casos de teste. O que não pôde ser conferido (site publicado e Neon) está marcado no texto.
