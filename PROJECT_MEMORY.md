# Memória Técnica e Científica do Projeto — LotoAnalítica (Mega-Sena & +Milionária)

Este documento consolida toda a arquitetura, os teoremas matemáticos implementados, os testes empíricos (Walk-Forward de 2026 e auditoria de 12 meses) e as regras de ouro descobertas ao longo da evolução dos dois projetos irmãos:
- **Mega-Sena (`lottery-dashboard`)**: Porta `3000`, Universo $N = 60$, $k = 6\dots10$, base oficial em `data/Mega-Sena.xlsx` / `data/Mega-Sena (3).xlsx`.
- **+Milionária (`MMlottery`)**: Porta `3001`, Matriz Dupla $N = 50$ ($k = 6\dots10$) + Trevos $1\dots6$ ($2$ trevos), base oficial em `data/+Milionária.xlsx` / `data/Milionaria.xlsx`.

---

## 1. Arquitetura e Módulos Principais

1. **`walkForwardEngine.js` (Motor Agnóstico Compartilhado — idêntico nos dois repositórios)**:
   - Exporta `runWalkForwardSimulation`, `clearWalkForwardCache`, `passesOrderAndModularFilter`, `calcZiembaAntiCrowdScore`, `VALID_MODELS` e `MODEL_LABELS`.
   - Valida rigorosamente:
     - `targetConcurso` (futuro para geração ou passado para auditoria automática `targetAuditSummary`);
     - `lookbackCount` e `windowDraws` (`windowDraws.length === Number(lookbackCount)` e todos os concursos estritamente `< targetConcurso` — **zero vazamento de futuro**);
     - `model` restrito a `VALID_MODELS`: `'vetor_paginado'` (Modo A), `'vetor_feixe'` (Modo B), `'vetor_nucleo'` (Modo C) e `'regressivo_elite'` (Modo R).
2. **`server.js` (Backend Express + Motores Base A, B e C + Endpoints Zero-Token)**:
   - `POST /api/generate`: geração principal de jogos (com ou sem filtro Walk-Forward, Fechamento Enxuto, Modo Virada e Bolão `6–10` dezenas).
   - `POST /api/walk-forward`: simulação interativa completa com auditoria passo a passo e simulador de garantias.
   - `POST /api/draws/add`: cadastro rápido de novo sorteio pela interface (salva em `data/custom_draws.json` e anexa diretamente no XML da planilha `.xlsx` via `JSZip`, limpando caches).
   - `POST /api/upload-xlsx`: substituição da planilha `.xlsx` oficial da Caixa em 1 clique pelo navegador.
3. **Scripts CLI de Auditoria Offline (Zero-Token)**:
   - `node validate_weight_bias.js`: audita 1 ano inteiro de sorteios ($\le t-1$) comparando pesos históricos vs. janela recente multi-escala, zonas de atraso e dezenas sub/supervalorizadas.
   - `node validate_2026_walkforward_pages.js`: executa o teste de mesa concurso por concurso desde `01/01/2026` (`#2955` na Mega-Sena e `#316` na +Milionária), mapeando em qual **Jogo # / Página #** saíram Duques, Ternos, Quadras e Quinas.

---

## 2. Teoremas Estatísticos, Combinatórios e de Conjuntos Implementados

Todos os modelos (`Modos A, B, C` puros em `server.js` e `Modo R / Universo / Fechamento` em `walkForwardEngine.js`) seguem 4 camadas matemáticas complementares:

### Camada 1 — Encolhimento Empírico de James-Stein (*Shrinkage Estimator*)
- Em alta dimensão ($\binom{60}{2} = 1.770$ pares na Mega-Sena; $\binom{50}{2} = 1.225$ na +Milionária), a coocorrência bruta sofre forte regressão à média.
- Aplicamos $\hat{c}_{ij}^{\text{JS}} = (1 - \lambda)c_{ij} + \lambda E[c]$ ($\lambda \in [0.60, 0.82]$), eliminando o sobreajuste a pares com picos aleatórios isolados.

### Camada 2 — Estatísticas de Ordem ($E[R_{(j)}]$) e Teorema do Conjunto Típico (AEP de Shannon)
- Num universo ordenado $1º \dots Nº$, os ranks das $k=6$ bolas sorteadas obedecem à esperança exata:
  $$E[R_{(j)}] = j \cdot \frac{N + 1}{k + 1}$$
  - **Mega-Sena ($N=60$):** $E[R] = [8,7º,\; 17,4º,\; 26,1º,\; 34,9º,\; 43,6º,\; 52,3º]$ (média real medida da 6ª bola: `53,3º`).
  - **+Milionária ($N=50$):** $E[R_{(6)}] = 43,7º$ (média real medida: `44,2º`).
- **Validação empírica em 2026 (140 concursos da Mega-Sena):**
  - Forçar `1` bola rígida em cada uma das 6 faixas de 10 (`1-1-1-1-1-1`) só ocorre em **`1,4%`** dos sorteios reais.
  - Já a **Partição em 3 Terços (`Topo + Meio + Cauda`, com presença dos 3 terços e máx. 3 por terço: `2-2-2`, `2-3-1`, `3-1-2`, `3-2-1`, etc.)** ocorre em **`80,0%`** dos sorteios reais!
- Por isso, todos os modos de Universo Inteiro obrigam cada bilhete a conter dezenas dos **3 Terços (`Topo + Meio + Cauda`)**, e o Fechamento de 18 dezenas reserva **3 pontes da Cauda** no núcleo.

### Camada 3 — Geometria Espacial, Aritmética Modular ($\bmod 10$) e Maturação de Atraso
- **Leis medidas em 3.094 concursos reais da Mega-Sena:**
  - Amplitude $X_{(k)} - X_{(1)} \ge 30$ (`91,98%` dos sorteios; $\ge 24$ na +Milionária);
  - Desvio padrão espacial $\sigma \in [11, 22]$ (`86,58%` dos sorteios);
  - Pelo menos `4` linhas distintas do volante (`80,92%`) e **no máximo `2` dezenas na mesma coluna ($\bmod 10$)** (`89,52%`);
  - Bloqueio de exaustão de ciclo curto: descarta combinações que acertaram $\ge 4$ dezenas nos últimos 15 sorteios (`99,32%` da história nunca repetiu Quadra+ em 15 concursos).
- **Zonas de Maturação / Atraso (medidas em 2026 inteiro):**
  - **Mega-Sena:** `Quente (gap 0–4) = 39,1%` | `Média (gap 5–14) = 40,2%` | `Madura (gap ≥ 15) = 20,7%` | Repetição imediata de $t-1$ (`gap = 0`) em **`52,7%`** dos sorteios.
  - **+Milionária:** `Quente (gap 0–4) = 46,2%` | `Média (gap 5–14) = 38,1%` | `Madura (gap ≥ 15) = 15,7%` | Repetição imediata (`gap = 0`) em **`54,3%`** dos sorteios.

### Camada 4 — Cobertura Turán/Steiner $C(v, k, 3)$ via *Simulated Annealing* e Ziemba EV (*Anti-Multidão*)
- **Fechamento Enxuto (`useCompactWheel = true`):** usa 320 iterações de *Simulated Annealing* para maximizar trincas únicas $\binom{k}{3}$ para `k = 6..10` dezenas (Bolão) e roda 400 simulações Monte Carlo para informar a garantia exata de Terno, Quadra e Quina caso 4, 5 ou 6 sorteadas caiam no núcleo.
- **Critério Pari-Mutuel de Ziemba (`viradaMode`):** pontua de `0` a `100` o potencial de rateio líquido, penalizando padrões humanos populares (datas `01–31`, múltiplos de 5/10, progressões aritméticas e repetição da última Mega da Virada).

---

## 3. Descobertas Empíricas Críticas e Armadilhas a Evitar (*Anti-Patterns*)

1. **Diferença de Memória Histórica entre Mega-Sena e +Milionária (Validado em 1 Ano Inteiro):**
   - Na **Mega-Sena** (`148` concursos / `888` bolas), preservar o peso histórico de 30 anos (`0.38 * freq + 0.18 * recentFreq + maturação`) **venceu** a janela curta em todos os cortes (`Top 20` de 30 anos capturou `36,49%` vs `33,33%` esperado).
   - Na **+Milionária** (`105` concursos / `630` bolas), a **Janela Multi-Escala Recente (`15 + 30 + 100`)** **venceu** o acumulado desde 2022 em todos os cortes e dobrou as Quadras na Página 1 em 2026.
2. **Nunca voltar à "Armadilha do Slot Fixo" no Walk-Forward:**
   - Avaliar se o `Slot #17` fez 3 acertos há 6 sorteios é ruído estatístico e destrói a cobertura disjunta. O Walk-Forward deve avaliar a **média por bilhete da Página 1 limpa de cada modelo** contra a esperança hipergeométrica (`0.60` Mega / `0.72` +Milionária).
3. **Votação Desduplicada por Modelo (`seenInMode`):**
   - Cada modelo tem direito a **1 voto único por dezena** em `numScore`. Sem isso, o `Modo C` (que repete a mesma dezena até 8x em 10 jogos) multiplica artificialmente seus votos e sequestra o núcleo.
4. **Uso Correto do `viradaMode` e do `useCompactWheel`:**
   - Em **sorteios comuns**, manter `viradaMode = false` (pois `9,2%` dos concursos regulares têm apenas `1` dezena $> 31$, como `#3091` e `#3094`). Ativar `viradaMode = true` apenas em prêmios acumulados gigantes / **Mega da Virada (`01/01/2027`)**.
   - Para **regularidade (10 jogos simples = R$ 60)**, usar `useCompactWheel = false` (Matriz Universo 3-Terços). Usar `useCompactWheel = true` (Núcleo de `18` dezenas ou Bolão de `7–10` dezenas) quando o objetivo for assumir variância para empilhar Quadra/Quina na mesma linha (especialmente na Mega da Virada, onde não acumula e 1–3 acertos não pagam).

---

## 4. Comandos Rápidos de Operação

```bash
# Iniciar servidor web
npm start

# Auditar distorção de pesos vs. ocorrências reais no último ano (zero tokens)
node validate_weight_bias.js

# Rodar teste de mesa Walk-Forward página a página de 2026 inteiro (zero tokens)
node validate_2026_walkforward_pages.js
```
