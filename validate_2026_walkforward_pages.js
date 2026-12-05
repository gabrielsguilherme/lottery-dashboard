#!/usr/bin/env node
/**
 * Teste de Mesa Walk-Forward de 2026 Inteiro (1º Concurso de Jan/2026 até o atual)
 * Para cada concurso t de 2026:
 *   - Usa ESTRITAMENTE os sorteios de #1 até #(t-1) (ex: #2955 usa #1..#2954; #3094 usa #1..#3093)
 *   - Gera 10 Páginas (100 jogos ordenados por peso: Jogo #1 ao Jogo #100) em cada motor
 *   - Registra EM QUAL JOGO # / PÁGINA # as dezenas sorteadas apareceram e quando ocorreram
 *     Duques (2), Ternos (3), Quadras (4), Quinas (5) e Senas (6)!
 *
 * Execução local (zero tokens):
 *   node validate_2026_walkforward_pages.js
 */

const mega = require('./server.js');

function parsePtBrDate(str) {
  if (!str) return null;
  const parts = String(str).trim().split('/');
  if (parts.length !== 3) return null;
  const [dd, mm, yyyy] = parts.map(Number);
  if (!dd || !mm || !yyyy) return null;
  return new Date(yyyy, mm - 1, dd);
}

async function main() {
  const draws = await mega.getDraws();
  const jan2026 = new Date(2026, 0, 1);

  const indices2026 = [];
  for (let i = 50; i < draws.length; i++) {
    const dt = parsePtBrDate(draws[i].data);
    if (dt && dt >= jan2026) indices2026.push(i);
  }

  const firstIdx = indices2026[0];
  const lastIdx = indices2026[indices2026.length - 1];
  const totalDraws = indices2026.length;
  const PAGES = 8; // 8 páginas (80 jogos) no Universo Inteiro; 4 páginas (40 jogos) no Fechamento 18 e Modo C; 6 páginas (60 jogos) no Modo A

  console.log('========================================================================================');
  console.log(`🧪 TESTE DE MESA WALK-FORWARD 2026 — MEGA-SENA`);
  console.log(`   Do 1º concurso de Jan/2026 (#${draws[firstIdx].concurso} em ${draws[firstIdx].data}, treino #1..#${draws[firstIdx].concurso - 1})`);
  console.log(`   Até o último concurso      (#${draws[lastIdx].concurso} em ${draws[lastIdx].data}, treino #1..#${draws[lastIdx].concurso - 1})`);
  console.log(`   Total: ${totalDraws} concursos avaliados x ${PAGES} páginas (100 jogos por concurso em cada modelo)`);
  console.log('========================================================================================');

  const modelsToAudit = [
    { key: 'wf_universo', label: 'Matriz Balanceada Universo (CW=false)' },
    { key: 'wf_fech18',   label: 'Fechamento Estratificado 18 (CW=true)' },
    { key: 'modo_a',      label: 'Modo A Puro (Vetor Determinístico)' },
    { key: 'modo_c',      label: 'Modo C Puro (5 Canais Condensados)' },
  ];

  const genMemo = new Map();
  const memoizedGen = (tr, opts) => {
    const k = `${tr.length}_${opts.mode || 'vetor_paginado'}_${opts.pageOffset || 0}_${opts._beamSeed || 0}`;
    if (genMemo.has(k)) return genMemo.get(k);
    const res = mega.generateGames(tr, { ...opts, _raw: true });
    genMemo.set(k, res);
    return res;
  };

  const statsByModel = {};
  for (const m of modelsToAudit) {
    statsByModel[m.key] = {
      label: m.label,
      // Estatística por página (Pág 1 a Pág 10)
      pages: Array.from({ length: PAGES }, (_, p) => ({
        page: p + 1,
        range: `#${p * 10 + 1}–#${(p + 1) * 10}`,
        totalHits: 0,
        h2: 0,
        h3: 0,
        h4: 0,
        h5: 0,
        h6: 0,
      })),
      drawsWith3PlusIn100: 0,
      drawsWith4PlusIn100: 0,
      drawsWith5PlusIn100: 0,
      firstTernoPositions: [],   // Em qual Jogo # (1..100) saiu o 1º Terno
      firstQuadraPositions: [],  // Em qual Jogo # (1..100) saiu a 1ª Quadra+
      all6BallsCoveredAtGame: [], // Em qual Jogo # todas as 6 bolas já tinham aparecido no acumulado
      notableHits: [],           // Lista de todas as Quadras (4), Quinas (5) e Senas (6) no ano!
      recentLast10: [],          // Detalhe dos últimos 10 concursos (#3085..#3094)
    };
  }

  for (let step = 0; step < indices2026.length; step++) {
    if (step > 0 && step % 25 === 0) {
      console.log(`   ... Processados ${step}/${indices2026.length} concursos de 2026 (atual: #${draws[indices2026[step]].concurso})`);
    }
    const idx = indices2026[step];
    const target = draws[idx];
    const train = draws.slice(0, idx); // ESTRITAMENTE #1 até #(t-1)!
    const window10 = train.slice(-10);

    // Universo Inteiro: 80 jogos (8 páginas) em 1 chamada rápida
    const sU = mega.runWalkForwardSimulation({
      targetConcurso: target.concurso,
      lookbackCount: 10,
      windowDraws: window10,
      allDraws: train,
      model: 'regressivo_elite',
      generateGamesFn: memoizedGen,
      count: 80,
      pageOffset: 0,
      useCompactWheel: false,
      viradaMode: false,
    });

    // Fechamento 18: 40 jogos (4 páginas — limite natural de empacotamento de Johnson A(18,6,4) <= 36)
    const sF = mega.runWalkForwardSimulation({
      targetConcurso: target.concurso,
      lookbackCount: 10,
      windowDraws: window10,
      allDraws: train,
      model: 'regressivo_elite',
      generateGamesFn: memoizedGen,
      count: 40,
      pageOffset: 0,
      useCompactWheel: true,
      wheelSize: 18,
      viradaMode: false,
    });

    // Modo A (6 páginas = 60 jogos) e Modo C (4 páginas = 40 jogos)
    const modoAList = [
      ...mega.generateGames(train, { mode: 'vetor_paginado', count: 30, pageOffset: 0, _raw: true, _beamSeed: 1000 }),
      ...mega.generateGames(train, { mode: 'vetor_paginado', count: 30, pageOffset: 1, _raw: true, _beamSeed: 1000 }),
    ];

    const modoCList = [
      ...mega.generateGames(train, { mode: 'vetor_nucleo', count: 20, pageOffset: 0, _raw: true, _beamSeed: 3000 }),
      ...mega.generateGames(train, { mode: 'vetor_nucleo', count: 20, pageOffset: 1, _raw: true, _beamSeed: 3000 }),
    ];

    const games100ByModel = {
      wf_universo: sU.recommendedGames,
      wf_fech18: sF.recommendedGames,
      modo_a: modoAList,
      modo_c: modoCList,
    };

    // Avalia os jogos contra `target.bolas`
    for (const m of modelsToAudit) {
      const st = statsByModel[m.key];
      const list = games100ByModel[m.key];
      const seenWinners = new Set();
      let gameWhereAll6Seen = null;
      let first3 = null;
      let first4Plus = null;
      let bestInDraw = { hits: -1, gameNum: -1, page: -1, nums: [] };

      for (let gIdx = 0; gIdx < list.length; gIdx++) {
        const nums = list[gIdx].numeros;
        const pIdx = Math.floor(gIdx / 10);
        const gameNum = gIdx + 1;

        let h = 0;
        for (const n of nums) {
          if (target.bolas.includes(n)) {
            h++;
            seenWinners.add(n);
          }
        }
        if (seenWinners.size === 6 && gameWhereAll6Seen === null) {
          gameWhereAll6Seen = gameNum;
        }

        const pg = st.pages[pIdx];
        if (pg) {
          pg.totalHits += h;
          if (h === 2) pg.h2++;
          else if (h === 3) pg.h3++;
          else if (h === 4) pg.h4++;
          else if (h === 5) pg.h5++;
          else if (h === 6) pg.h6++;
        }

        if (h >= 3 && first3 === null) first3 = gameNum;
        if (h >= 4 && first4Plus === null) first4Plus = gameNum;
        if (h > bestInDraw.hits) {
          bestInDraw = { hits: h, gameNum, page: pIdx + 1, nums };
        }

        if (h >= 4) {
          st.notableHits.push(
            `#${target.concurso} (${target.data}): ${h} ACERTOS no Jogo #${gameNum} (Pág.${pIdx + 1}) [${nums.map(x => String(x).padStart(2, '0')).join('-')}]`
          );
        }
      }

      if (first3 !== null) {
        st.drawsWith3PlusIn100++;
        st.firstTernoPositions.push(first3);
      }
      if (first4Plus !== null) {
        st.drawsWith4PlusIn100++;
        st.firstQuadraPositions.push(first4Plus);
      }
      if (bestInDraw.hits >= 5) st.drawsWith5PlusIn100++;
      if (gameWhereAll6Seen !== null) st.all6BallsCoveredAtGame.push(gameWhereAll6Seen);

      if (target.concurso >= draws[lastIdx].concurso - 9) {
        st.recentLast10.push(
          `#${target.concurso}: Máx=${bestInDraw.hits} no Jogo #${bestInDraw.gameNum} (Pág.${bestInDraw.page}) | 6/6 bolas vistas até Jogo #${gameWhereAll6Seen || 'Não cobriu'}`
        );
      }
    }
  }

  // Imprime resultados consolidados de 2026
  for (const m of modelsToAudit) {
    const st = statsByModel[m.key];
    const avgAll6 = st.all6BallsCoveredAtGame.length
      ? (st.all6BallsCoveredAtGame.reduce((a, b) => a + b, 0) / st.all6BallsCoveredAtGame.length).toFixed(1)
      : '-';
    const avgFirst3 = st.firstTernoPositions.length
      ? (st.firstTernoPositions.reduce((a, b) => a + b, 0) / st.firstTernoPositions.length).toFixed(1)
      : '-';
    const avgFirst4 = st.firstQuadraPositions.length
      ? (st.firstQuadraPositions.reduce((a, b) => a + b, 0) / st.firstQuadraPositions.length).toFixed(1)
      : '-';

    console.log(`\n----------------------------------------------------------------------------------------`);
    console.log(`📌 MODELO: ${st.label}`);
    console.log(`----------------------------------------------------------------------------------------`);
    console.log(`   Concursos em 2026 com >=3 acertos (Terno+) nos jogos gerados : ${st.drawsWith3PlusIn100}/${totalDraws} (${((st.drawsWith3PlusIn100 / totalDraws) * 100).toFixed(1)}%) | Posição média do 1º Terno: Jogo #${avgFirst3}`);
    console.log(`   Concursos em 2026 com >=4 acertos (Quadra+) nos jogos gerados: ${st.drawsWith4PlusIn100}/${totalDraws} (${((st.drawsWith4PlusIn100 / totalDraws) * 100).toFixed(1)}%) | Posição média da 1ª Quadra+: Jogo #${avgFirst4}`);
    console.log(`   Concursos onde todas as 6 bolas saíram no universo gerado    : ${st.all6BallsCoveredAtGame.length}/${totalDraws} (em média já vistas até o Jogo #${avgAll6})`);

    console.log(`\n   Distribuição por Página (Valida se a Página 1 realmente concentra mais acertos que as seguintes):`);
    console.log(`   Página  | Jogos     | Média/Jogo | Duques(2) | Ternos(3) | Quadras(4) | Quinas(5) | Senas(6)`);
    const maxPagesToPrint = m.key === 'wf_universo' ? 8 : m.key === 'modo_a' ? 6 : 4;
    for (let p = 0; p < maxPagesToPrint; p++) {
      const pg = st.pages[p];
      const avgG = (pg.totalHits / (totalDraws * 10)).toFixed(3);
      console.log(
        `   Pág. ${String(pg.page).padStart(2, ' ')} | ${pg.range.padEnd(9, ' ')} |   ${avgG}    |    ${String(pg.h2).padStart(3, ' ')}    |    ${String(pg.h3).padStart(3, ' ')}    |     ${String(pg.h4).padStart(2, ' ')}     |     ${String(pg.h5).padStart(2, ' ')}    |    ${String(pg.h6).padStart(2, ' ')}`
      );
    }

    if (st.notableHits.length > 0) {
      console.log(`\n   🏆 Quadras, Quinas e Senas encontradas em 2026 (estritamente com dados até t-1):`);
      st.notableHits.forEach(line => console.log(`     - ${line}`));
    } else {
      console.log(`\n   🏆 Quadras, Quinas e Senas encontradas em 2026: Nenhuma nos primeiros ${maxPagesToPrint * 10} jogos.`);
    }

    console.log(`\n   🔎 Últimos 10 concursos (#${draws[lastIdx].concurso - 9} a #${draws[lastIdx].concurso}):`);
    st.recentLast10.forEach(line => console.log(`     ${line}`));
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
