# Instruções de Contexto do Agente (LotoAnalítica)

Antes de modificar qualquer lógica estatística, filtros ou geração de jogos neste repositório, **leia obrigatoriamente o arquivo [`PROJECT_MEMORY.md`](./PROJECT_MEMORY.md)** na raiz do projeto.

Regras essenciais resumidas:
1. `walkForwardEngine.js` é compartilhado de forma agnóstica entre `lottery-dashboard` (Mega-Sena) e `MMlottery` (+Milionária) — mantenha ambos sincronizados e preserve as validações estritas (`windowDraws.length === Number(lookbackCount)`, `concurso < targetConcurso` e `VALID_MODELS`).
2. Todos os modelos (`Modos A, B, C` em `server.js` e `Modo R` em `walkForwardEngine.js`) devem respeitar os 4 teoremas validados: James-Stein Shrinkage, Estatísticas de Ordem $E[R_{(j)}]$ em 3 Terços (`Topo + Meio + Cauda`), Geometria Modular ($\bmod 10 \le 2$ por coluna e amplitude mínima) e Ziemba Anti-Multidão.
3. Antes de alterar pesos, valide sempre nos scripts locais zero-token `node validate_weight_bias.js` e `node validate_2026_walkforward_pages.js` para garantir que não haja regressão fora da amostra.
