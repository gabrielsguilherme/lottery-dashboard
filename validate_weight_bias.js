#!/usr/bin/env node
/**
 * Validador Offline (Zero-Token) de Distorção de Pesos vs. Ocorrências Reais no Último Ano
 * Uso local a qualquer momento:
 *   node validate_weight_bias.js
 *   node validate_weight_bias.js --concursos=120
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
  const argConc = process.argv.find(a => a.startsWith('--concursos='));
  const draws = await mega.getDraws();
  const latestDraw = draws[draws.length - 1];
  const latestDate = parsePtBrDate(latestDraw.data);

  let evalIndices = [];
  if (argConc) {
    const n = Math.max(10, parseInt(argConc.split('=')[1], 10) || 115);
    for (let i = Math.max(50, draws.length - n); i < draws.length; i++) evalIndices.push(i);
  } else if (latestDate) {
    const oneYearAgo = new Date(latestDate.getTime() - 365 * 24 * 60 * 60 * 1000);
    for (let i = 50; i < draws.length; i++) {
      const dt = parsePtBrDate(draws[i].data);
      if (dt && dt >= oneYearAgo) evalIndices.push(i);
    }
  } else {
    for (let i = Math.max(50, draws.length - 115); i < draws.length; i++) evalIndices.push(i);
  }

  const firstIdx = evalIndices[0];
  const lastIdx = evalIndices[evalIndices.length - 1];
  const totalConcursos = evalIndices.length;
  const totalBallsDrawn = totalConcursos * 6;
  const maxBall = 60;
  const expectedRandomAvg = (6 * 6) / maxBall; // 0.60

  console.log('================================================================================');
  console.log(`📊 AUDITORIA DE 1 ANO — MEGA-SENA (#${draws[firstIdx].concurso} [${draws[firstIdx].data}] a #${draws[lastIdx].concurso} [${draws[lastIdx].data}])`);
  console.log(`   Total avaliado: ${totalConcursos} concursos (${totalBallsDrawn} dezenas sorteadas) | Zero Vazamento (treino <= t-1)`);
  console.log('================================================================================');

  // Pré-computa a Página 1 de cada modo apenas 1 vez por concurso desde (firstIdx - 10) até lastIdx
  // Isso torna o Walk-Forward de 10 concursos 100% exato e 11x mais rápido!
  const preloadStart = Math.max(20, firstIdx - 10);
  const page1Cache = {
    vetor_paginado: {},
    vetor_feixe: {},
    vetor_nucleo: {},
  };

  for (let idx = preloadStart; idx <= lastIdx; idx++) {
    const train = draws.slice(0, idx);
    page1Cache.vetor_paginado[idx] = mega.generateGames(train, { mode: 'vetor_paginado', count: 10, pageOffset: 0, _raw: true, _beamSeed: 1000 });
    page1Cache.vetor_feixe[idx]    = mega.generateGames(train, { mode: 'vetor_feixe',    count: 10, pageOffset: 0, _raw: true, _beamSeed: 2000 });
    page1Cache.vetor_nucleo[idx]   = mega.generateGames(train, { mode: 'vetor_nucleo',   count: 10, pageOffset: 0, _raw: true, _beamSeed: 3000 });
  }

  // Contadores de validação para o ano inteiro
  const fAllTerceiles = { top20: 0, mid20: 0, bottom20: 0 }; // Dezenas quentes vs frias de 30 anos
  const rankBucketsCurrent = new Array(maxBall + 1).fill(0); // Onde caíram no Ranking Atual (com fAll + Modos)
  const rankBucketsRecent  = new Array(maxBall + 1).fill(0); // Onde cairiam num Ranking Recente Multi-Escala (sem 30 anos)
  const rankBucketsPure30Y = new Array(maxBall + 1).fill(0); // Onde cairiam usando só Frequência de 30 anos

  let drawsWithRepeatGap0 = 0;
  let gapZoneHits = { hot0_4: 0, mid5_14: 0, mature15Plus: 0 };
  let modeVotesOnWinners = { zeroVotes: 0, oneVote: 0, twoVotes: 0, threeVotes: 0 };
  let bottomRankProfile = { count: 0, avgFAll: 0, avgRecent30: 0, avgGap: 0, zeroVotePct: 0 };

  const perNumberStats = Array.from({ length: maxBall + 1 }, (_, n) => ({
    n,
    occurrencesYear: 0,
    avgRankCurrent: 0,
    avgFAllBefore: 0,
  }));

  for (const idx of evalIndices) {
    const actual = draws[idx];
    const train = draws.slice(0, idx);

    // 1. Estatísticas de treino estrito (0 .. idx-1)
    const freqAll = new Array(maxBall + 1).fill(0);
    const freq15 = new Array(maxBall + 1).fill(0);
    const freq30 = new Array(maxBall + 1).fill(0);
    const freq100 = new Array(maxBall + 1).fill(0);
    const freq300 = new Array(maxBall + 1).fill(0);
    const lastSeen = new Array(maxBall + 1).fill(-1);

    for (let t = 0; t < train.length; t++) {
      for (const b of train[t].bolas) {
        freqAll[b]++;
        lastSeen[b] = t;
        if (t >= train.length - 300) freq300[b]++;
        if (t >= train.length - 100) freq100[b]++;
        if (t >= train.length - 30)  freq30[b]++;
        if (t >= train.length - 15)  freq15[b]++;
      }
    }

    const gaps = new Array(maxBall + 1).fill(0);
    for (let n = 1; n <= maxBall; n++) {
      gaps[n] = lastSeen[n] >= 0 ? (train.length - 1 - lastSeen[n]) : train.length;
    }

    // 2. Pesos adaptativos exatos da janela Walk-Forward [idx-10 .. idx-1]
    const mWeights = {};
    for (const m of ['vetor_paginado', 'vetor_feixe', 'vetor_nucleo']) {
      let totH = 0, totT = 0, h3 = 0;
      for (let w = Math.max(20, idx - 10); w < idx; w++) {
        const wBalls = draws[w].bolas;
        for (const g of page1Cache[m][w]) {
          const h = g.numeros.filter(x => wBalls.includes(x)).length;
          totH += h;
          totT++;
          if (h >= 3) h3++;
        }
      }
      const avgH = totH / Math.max(1, totT);
      mWeights[m] = Math.min(2.8, Math.max(0.35, (avgH / expectedRandomAvg) * 1.15 + (h3 / 10) * 0.45));
    }

    // 3. Ranking ATUAL do motor (walkForwardEngine.js)
    const maxFAll = Math.max(1, ...freqAll);
    const maxF30 = Math.max(1, ...freq30);
    const prevBalls = train[train.length - 1].bolas;
    const scoreCurrent = new Array(maxBall + 1).fill(0);
    const voteCountByNum = new Array(maxBall + 1).fill(0);

    for (let n = 1; n <= maxBall; n++) {
      const gap = gaps[n];
      const mat = gap >= 15 && gap <= 38 ? 0.20 : gap >= 5 && gap <= 14 ? 0.14 : gap <= 4 ? 0.12 : 0.08;
      scoreCurrent[n] = (freqAll[n] / maxFAll) * 0.38 + (freq30[n] / maxF30) * 0.18 + mat + (prevBalls.includes(n) ? 0.05 : 0);
    }

    for (const m of ['vetor_paginado', 'vetor_feixe', 'vetor_nucleo']) {
      const p1 = page1Cache[m][idx];
      const seen = new Set();
      for (let r = 0; r < p1.length; r++) {
        const boost = (10 - r) / 10;
        for (const n of p1[r].numeros) {
          if (seen.has(n)) continue;
          seen.add(n);
          scoreCurrent[n] += mWeights[m] * (0.28 + 0.14 * boost);
          voteCountByNum[n]++;
        }
      }
    }

    const rankedCurrent = Array.from({ length: maxBall }, (_, i) => i + 1).sort((a, b) => scoreCurrent[b] - scoreCurrent[a]);
    const rankOfCurrent = {};
    rankedCurrent.forEach((n, i) => (rankOfCurrent[n] = i + 1));

    // 4. Ranking Puro 30 Anos (fAll)
    const ranked30Y = Array.from({ length: maxBall }, (_, i) => i + 1).sort((a, b) => freqAll[b] - freqAll[a]);
    const rankOf30Y = {};
    ranked30Y.forEach((n, i) => (rankOf30Y[n] = i + 1));

    // 5. Ranking Multi-Escala Recente (15 + 30 + 100 + 300 sorteios + maturação, ZERO peso de 1996)
    const maxF15 = Math.max(1, ...freq15);
    const maxF100 = Math.max(1, ...freq100);
    const maxF300 = Math.max(1, ...freq300);
    const scoreRecent = new Array(maxBall + 1).fill(0);
    for (let n = 1; n <= maxBall; n++) {
      const gap = gaps[n];
      const mat = gap >= 12 && gap <= 32 ? 0.22 : gap === 0 ? 0.16 : gap <= 4 ? 0.15 : 0.10;
      scoreRecent[n] =
        (freq15[n] / maxF15) * 0.25 +
        (freq30[n] / maxF30) * 0.28 +
        (freq100[n] / maxF100) * 0.25 +
        (freq300[n] / maxF300) * 0.22 +
        mat;
    }
    const rankedRecent = Array.from({ length: maxBall }, (_, i) => i + 1).sort((a, b) => scoreRecent[b] - scoreRecent[a]);
    const rankOfRecent = {};
    rankedRecent.forEach((n, i) => (rankOfRecent[n] = i + 1));

    // 6. Contabiliza onde caíram as 6 bolas reais de `actual`
    for (let n = 1; n <= maxBall; n++) {
      perNumberStats[n].avgRankCurrent += rankOfCurrent[n];
      perNumberStats[n].avgFAllBefore += freqAll[n];
    }

    let hadGap0 = false;
    for (const b of actual.bolas) {
      perNumberStats[b].occurrencesYear++;

      // Terceiles de 30 anos
      if (rankOf30Y[b] <= 20) fAllTerceiles.top20++;
      else if (rankOf30Y[b] <= 40) fAllTerceiles.mid20++;
      else fAllTerceiles.bottom20++;

      rankBucketsCurrent[rankOfCurrent[b]]++;
      rankBucketsRecent[rankOfRecent[b]]++;
      rankBucketsPure30Y[rankOf30Y[b]]++;

      // Atrasos
      if (gaps[b] === 0) hadGap0 = true;
      if (gaps[b] <= 4) gapZoneHits.hot0_4++;
      else if (gaps[b] <= 14) gapZoneHits.mid5_14++;
      else gapZoneHits.mature15Plus++;

      // Votos dos modelos
      const vc = voteCountByNum[b];
      if (vc === 0) modeVotesOnWinners.zeroVotes++;
      else if (vc === 1) modeVotesOnWinners.oneVote++;
      else if (vc === 2) modeVotesOnWinners.twoVotes++;
      else modeVotesOnWinners.threeVotes++;

      if (rankOfCurrent[b] >= 45) {
        bottomRankProfile.count++;
        bottomRankProfile.avgFAll += freqAll[b];
        bottomRankProfile.avgRecent30 += freq30[b];
        bottomRankProfile.avgGap += gaps[b];
        if (vc === 0) bottomRankProfile.zeroVotePct++;
      }
    }
    if (hadGap0) drawsWithRepeatGap0++;
  }

  // Imprime Relatório
  console.log('\n1️⃣ TESTE DO "VIÉS DE 30 ANOS" (Frequência histórica desde 1996 prevê o último ano?):');
  console.log(`   Esperado se 30 anos NÃO tiver poder preditivo (uniforme 33.3% cada faixa de 20 dezenas): ${(totalBallsDrawn / 3).toFixed(1)} bolas`);
  console.log(`   - Top 20 mais frequentes de 30 anos (1º–20º) : ${fAllTerceiles.top20}/${totalBallsDrawn} (${((fAllTerceiles.top20 / totalBallsDrawn) * 100).toFixed(2)}%)`);
  console.log(`   - Meio 20 de 30 anos               (21º–40º): ${fAllTerceiles.mid20}/${totalBallsDrawn} (${((fAllTerceiles.mid20 / totalBallsDrawn) * 100).toFixed(2)}%)`);
  console.log(`   - Bottom 20 "frias" de 30 anos     (41º–60º): ${fAllTerceiles.bottom20}/${totalBallsDrawn} (${((fAllTerceiles.bottom20 / totalBallsDrawn) * 100).toFixed(2)}%)`);

  const sumUpTo = (arr, k) => arr.slice(1, k + 1).reduce((a, b) => a + b, 0);
  console.log('\n2️⃣ COMPARAÇÃO DE CAPTURA POR TAMANHO DE UNIVERSO NO ÚLTIMO ANO INTEIRO:');
  console.log('   Corte      | Esperado Aleat. | Ranking Puro 30 Anos | Ranking ATUAL Projeto | Ranking Recente Multi-Escala');
  for (const cut of [12, 18, 24, 30, 36, 42, 48]) {
    const exp = ((cut / maxBall) * 100).toFixed(1) + '%';
    const p30 = ((sumUpTo(rankBucketsPure30Y, cut) / totalBallsDrawn) * 100).toFixed(1) + '%';
    const cur = ((sumUpTo(rankBucketsCurrent, cut) / totalBallsDrawn) * 100).toFixed(1) + '%';
    const rec = ((sumUpTo(rankBucketsRecent,  cut) / totalBallsDrawn) * 100).toFixed(1) + '%';
    console.log(
      `   Top ${String(cut).padStart(2, ' ')}/60 |     ${exp.padStart(6, ' ')}      |        ${p30.padStart(6, ' ')}        |        ${cur.padStart(6, ' ')}         |           ${rec.padStart(6, ' ')}`
    );
  }

  console.log('\n3️⃣ DISTORÇÃO DE PESOS: DEZENAS QUE MAIS SAÍRAM NO ANO MAS ERAM JOGADAS PRO FUNDO DO RANKING:');
  const distorted = perNumberStats
    .slice(1)
    .map(x => ({
      n: x.n,
      occ: x.occurrencesYear,
      avgRank: Number((x.avgRankCurrent / totalConcursos).toFixed(1)),
      avgFAll: Math.round(x.avgFAllBefore / totalConcursos),
    }))
    .sort((a, b) => b.occ - a.occ);

  const avgOccExpected = (totalBallsDrawn / maxBall).toFixed(1);
  console.log(`   Média esperada de aparições por dezena no ano: ${avgOccExpected}x`);
  console.log('   Top 10 dezenas MAIS SORTEADAS no último ano vs. Posição Média que nosso motor dava a elas:');
  distorted.slice(0, 10).forEach(d => {
    const flag = d.avgRank > 35 ? '⚠️ SUBVALORIZADA PELO VIÉS DE 30 ANOS!' : '✅ Bem posicionada';
    console.log(`   - Dezena ${String(d.n).padStart(2, '0')}: saiu ${String(d.occ).padStart(2, ' ')}x no ano | Rank Médio no Motor = ${String(d.avgRank).padStart(4, ' ')}º/60 | Freq.30Anos=${d.avgFAll} | ${flag}`);
  });

  console.log('\n   Top 8 dezenas MAIS SUPERVALORIZADAS pelo motor (Rank Médio Top 15, mas saíram pouco no ano):');
  const overvalued = [...distorted].filter(d => d.avgRank <= 18).sort((a, b) => a.occ - b.occ).slice(0, 8);
  overvalued.forEach(d => {
    console.log(`   - Dezena ${String(d.n).padStart(2, '0')}: saiu apenas ${String(d.occ).padStart(2, ' ')}x no ano | Rank Médio no Motor = ${String(d.avgRank).padStart(4, ' ')}º/60 | Freq.30Anos=${d.avgFAll}`);
  });

  console.log('\n4️⃣ REPETIÇÃO IMEDIATA (GAP=0) E ZONAS DE ATRASO NO ÚLTIMO ANO:');
  console.log(`   - Concursos que repetiram >=1 dezena do sorteio anterior (gap=0): ${drawsWithRepeatGap0}/${totalConcursos} (${((drawsWithRepeatGap0 / totalConcursos) * 100).toFixed(1)}%)`);
  console.log(`   - Distribuição das bolas por atraso: Quente(0..4)=${((gapZoneHits.hot0_4 / totalBallsDrawn) * 100).toFixed(1)}% | Média(5..14)=${((gapZoneHits.mid5_14 / totalBallsDrawn) * 100).toFixed(1)}% | Madura(>=15)=${((gapZoneHits.mature15Plus / totalBallsDrawn) * 100).toFixed(1)}%`);
  if (bottomRankProfile.count > 0) {
    console.log(
      `   - Perfil das ${bottomRankProfile.count} bolas sorteadas que estavam escondidas no Rank 45º–60º: ` +
      `Freq30Anos Média=${(bottomRankProfile.avgFAll / bottomRankProfile.count).toFixed(0)} | ` +
      `Últ30 Média=${(bottomRankProfile.avgRecent30 / bottomRankProfile.count).toFixed(2)} | ` +
      `Sem votos na Pág.1=${((bottomRankProfile.zeroVotePct / bottomRankProfile.count) * 100).toFixed(1)}%`
    );
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
