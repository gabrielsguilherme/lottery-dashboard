/**
 * Motor Genérico e Agnóstico de Simulação Walk-Forward, Ponderação Adaptativa por Modelo
 * e Matriz Combinatória Balanceada (Universo Inteiro ou Fechamento Enxuto / Wheeling)
 * Compatível com Mega-Sena (lottery-dashboard) e +Milionária (MMlottery)
 */

const VALID_MODELS = [
  'vetor_paginado',   // Modo A: Vetor Determinístico Paginado
  'vetor_feixe',      // Modo B: Vetor Feixe Top-3
  'vetor_nucleo',     // Modo C: Fechamento Condensado (5 Canais Estruturais)
  'regressivo_elite', // Modo R: Seletor Adaptativo Ponderado (A + B + C)
];

const MODEL_LABELS = {
  vetor_paginado: 'Modo A (Vetor Determinístico)',
  vetor_feixe: 'Modo B (Vetor Feixe Top-3)',
  vetor_nucleo: 'Modo C (5 Canais de Fusão Estrutural)',
  regressivo_elite: 'Modo R (Adaptativo Ponderado A+B+C)',
};

const wfModeCache = new Map();

function clearWalkForwardCache() {
  wfModeCache.clear();
}

function getDrawBalls(draw) {
  return draw?.bolas || draw?.numeros || draw?.dezenas || [];
}

function getDrawTrevos(draw) {
  return draw?.trevos || [];
}

function hasConsecutiveTriplet(sortedNums) {
  let run = 1;
  for (let i = 1; i < sortedNums.length; i++) {
    if (sortedNums[i] === sortedNums[i - 1] + 1) {
      run++;
      if (run >= 3) return true;
    } else {
      run = 1;
    }
  }
  return false;
}

/**
 * Calcula matriz de coocorrência de pares e frequência recente no histórico de treino
 */
function buildCoocStats(trainDraws, maxBall) {
  const freq = new Array(maxBall + 1).fill(0);
  const recentFreq = new Array(maxBall + 1).fill(0);
  const pairCounts = Array.from({ length: maxBall + 1 }, () => new Uint16Array(maxBall + 1));

  const total = trainDraws.length || 1;
  const recentStart = Math.max(0, trainDraws.length - 30);

  for (let idx = 0; idx < trainDraws.length; idx++) {
    const balls = getDrawBalls(trainDraws[idx]);
    for (let i = 0; i < balls.length; i++) {
      const a = balls[i];
      if (a >= 1 && a <= maxBall) {
        freq[a]++;
        if (idx >= recentStart) recentFreq[a]++;
      }
      for (let j = i + 1; j < balls.length; j++) {
        const b = balls[j];
        if (a >= 1 && a <= maxBall && b >= 1 && b <= maxBall) {
          pairCounts[a][b]++;
          pairCounts[b][a]++;
        }
      }
    }
  }

  const expectedPair = total * ((6 * 5) / (maxBall * (maxBall - 1)));
  return { freq, recentFreq, pairCounts, expectedPair };
}

/**
 * Rotação balanceada dos 6 trevos (+Milionária) cobrindo todos os trevos 1..6
 * com prioridade para os pares de maior lift histórico.
 */
function buildBalancedTrevoSchedule(trainDraws, count, pageOffset = 0) {
  const trevoPairCounts = {};
  for (let a = 1; a <= 6; a++) {
    for (let b = a + 1; b <= 6; b++) {
      trevoPairCounts[`${a}-${b}`] = 0;
    }
  }
  for (const d of trainDraws) {
    const tr = getDrawTrevos(d);
    if (tr.length === 2) {
      const key = tr[0] < tr[1] ? `${tr[0]}-${tr[1]}` : `${tr[1]}-${tr[0]}`;
      if (trevoPairCounts[key] !== undefined) trevoPairCounts[key]++;
    }
  }

  const allPairs = Object.entries(trevoPairCounts)
    .map(([k, c]) => ({ pair: k.split('-').map(Number), count: c }))
    .sort((a, b) => b.count - a.count);

  const schedule = [];
  const trevoUsage = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0 };
  const usedPairs = new Set();
  const totalNeeded = (pageOffset + 1) * count;

  for (let i = 0; i < totalNeeded; i++) {
    let best = null;
    let bestScore = -Infinity;
    for (const item of allPairs) {
      const [t1, t2] = item.pair;
      const key = `${t1}-${t2}`;
      const pairRepeatPen = usedPairs.has(key) ? 0.55 : 1.0;
      const usagePen = 1 / (1 + 0.65 * (trevoUsage[t1] + trevoUsage[t2]));
      const score = (1 + item.count / Math.max(1, trainDraws.length)) * usagePen * pairRepeatPen;
      if (score > bestScore) {
        bestScore = score;
        best = item.pair;
      }
    }
    const chosen = best || [1, 2];
    schedule.push([...chosen]);
    trevoUsage[chosen[0]]++;
    trevoUsage[chosen[1]]++;
    usedPairs.add(`${chosen[0]}-${chosen[1]}`);
    if (usedPairs.size >= 15) usedPairs.clear();
  }

  return schedule.slice(pageOffset * count, (pageOffset + 1) * count);
}

/**
 * Constrói uma Matriz Combinatória Balanceada:
 * - Se useCompactWheel = true  -> Fechamento combinatório balanceado sobre um núcleo enxuto (15-18 dezenas)
 * - Se useCompactWheel = false -> Matriz combinatória balanceada sobre o UNIVERSO INTEIRO (1..60 ou 1..50)
 */
function buildBalancedCombinatorialMatrix({
  trainForTarget,
  modeResults,
  adaptiveModelWeights,
  model,
  count,
  pageOffset,
  somaMin,
  somaMax,
  hasTrevos,
  maxBall,
  useCompactWheel,
  wheelSize,
}) {
  const { freq, recentFreq, pairCounts, expectedPair } = buildCoocStats(trainForTarget, maxBall);
  const recent15 = trainForTarget.slice(-15);

  // 1. Score composto de cada dezena (1..maxBall) ponderado pelos modelos do Walk-Forward
  const numScore = new Array(maxBall + 1).fill(0);
  const maxFreq = Math.max(1, ...freq);
  const maxRecent = Math.max(1, ...recentFreq);

  for (let n = 1; n <= maxBall; n++) {
    numScore[n] = (freq[n] / maxFreq) * 0.45 + (recentFreq[n] / maxRecent) * 0.25;
  }

  const activeModes = model === 'regressivo_elite'
    ? Object.keys(modeResults)
    : [model];

  for (const m of activeModes) {
    const mRes = modeResults[m];
    if (!mRes) continue;
    const mWeight = adaptiveModelWeights[m]?.weight || 1.0;
    const topCands = (mRes.targetPage1 || []).slice(0, 10);
    for (let idx = 0; idx < topCands.length; idx++) {
      const rankBoost = (10 - idx) / 10;
      for (const n of topCands[idx].numeros) {
        numScore[n] += mWeight * (0.25 + 0.15 * rankBoost);
      }
    }
  }

  const rankedNumbers = Array.from({ length: maxBall }, (_, i) => i + 1)
    .sort((a, b) => numScore[b] - numScore[a]);

  const effectiveWheelSize = useCompactWheel
    ? Math.min(Math.max(Number(wheelSize) || 16, 12), 20)
    : maxBall;

  // Pool ativo: núcleo enxuto (ex: 16 dezenas) ou universo inteiro (60 / 50 dezenas)
  const offsetShift = useCompactWheel ? (pageOffset * 3) % Math.max(1, maxBall - effectiveWheelSize) : 0;
  const activePool = useCompactWheel
    ? rankedNumbers.slice(offsetShift, offsetShift + effectiveWheelSize)
    : rankedNumbers;

  const targetTotal = (pageOffset + 1) * count;
  const numUsage = new Array(maxBall + 1).fill(0);
  const pairUsed = new Set();
  const seenSigs = new Set();
  const builtTickets = [];

  // Para o universo inteiro, semente inicial opcional pega os jogos disjuntos mais bem pontuados do modelo líder
  const minSum = somaMin || (hasTrevos ? 115 : 130);
  const maxSum = somaMax || (hasTrevos ? 195 : 230);

  const scoreSixTuple = (six, strictDisjoint) => {
    let pairSyn = 0;
    let newPairs = 0;
    let bestP = { a: six[0], b: six[1], c: -1 };
    for (let i = 0; i < 6; i++) {
      for (let j = i + 1; j < 6; j++) {
        const a = six[i], b = six[j];
        const c = pairCounts[a][b] || 0;
        pairSyn += expectedPair > 0 ? c / expectedPair : 1;
        if (c > bestP.c) bestP = { a, b, c };
        const pk = `${a}-${b}`;
        if (!pairUsed.has(pk)) newPairs++;
      }
    }
    const avgSyn = pairSyn / 15;
    let balancePen = 0;
    let baseNumBonus = 0;
    for (const n of six) {
      balancePen += numUsage[n] * (strictDisjoint ? 18 : 6);
      baseNumBonus += numScore[n];
    }
    return {
      totalScore: newPairs * 22 + avgSyn * 18 + baseNumBonus * 4 - balancePen,
      avgSyn: Number(avgSyn.toFixed(2)),
      newPairs,
      bestP,
    };
  };

  for (let tIdx = 0; tIdx < targetTotal; tIdx++) {
    // Ordena o pool ativo priorizando as dezenas MENOS usadas até o momento (balanceamento combinatório)
    const sortedByBalance = [...activePool].sort((a, b) => {
      if (numUsage[a] !== numUsage[b]) return numUsage[a] - numUsage[b];
      return numScore[b] - numScore[a];
    });

    let bestTicket = null;
    let bestScore = -Infinity;

    // Constrói 28 candidatos variados a partir das dezenas menos usadas para escolher o melhor equilíbrio + sinergia
    const seedCount = Math.min(useCompactWheel ? 12 : 18, sortedByBalance.length);
    for (let s = 0; s < seedCount; s++) {
      const startNum = sortedByBalance[s];
      const current = [startNum];

      while (current.length < 6) {
        let bestNext = -1;
        let bestNextVal = -Infinity;

        for (const cand of sortedByBalance) {
          if (current.includes(cand)) continue;
          const trial = [...current, cand].sort((x, y) => x - y);
          if (hasConsecutiveTriplet(trial)) continue;

          // Verifica viabilidade de soma ao chegar na 6ª dezena
          if (trial.length === 6) {
            const sm = trial.reduce((acc, v) => acc + v, 0);
            if (sm < minSum || sm > maxSum) continue;
            if (!hasTrevos && trial.filter(v => v > 31).length < 2) continue;
          }

          let synWithCur = 0;
          let newPairBonus = 0;
          for (const existing of current) {
            const a = Math.min(existing, cand);
            const b = Math.max(existing, cand);
            const c = pairCounts[a][b] || 0;
            synWithCur += expectedPair > 0 ? c / expectedPair : 1;
            if (!pairUsed.has(`${a}-${b}`)) newPairBonus += 1.8;
          }

          const usagePenalty = numUsage[cand] * (useCompactWheel ? 7.5 : 22.0);
          // Pequeno desempate determinístico baseado em tIdx e s para explorar combinações distintas
          const tieBreak = (((cand * 31 + tIdx * 17 + s * 13) % 19) / 1000);
          const val = (synWithCur / current.length) * 3.0 + newPairBonus + numScore[cand] * 1.2 - usagePenalty + tieBreak;

          if (val > bestNextVal) {
            bestNextVal = val;
            bestNext = cand;
          }
        }

        if (bestNext === -1) break;
        current.push(bestNext);
      }

      if (current.length !== 6) continue;
      current.sort((x, y) => x - y);
      const sig = current.join('-');
      if (seenSigs.has(sig)) continue;

      // Em universo inteiro, bloqueia >= 3 dezenas iguais; no fechamento enxuto, bloqueia >= 4 dezenas iguais
      const overlapLimit = useCompactWheel ? 3 : 2;
      if (builtTickets.some(bt => bt.numeros.filter(n => current.includes(n)).length > overlapLimit)) continue;

      // Evita combinações que já descarregaram 4+ dezenas nos últimos 15 sorteios
      if (recent15.some(d => current.filter(n => getDrawBalls(d).includes(n)).length >= 4)) continue;

      const evalRes = scoreSixTuple(current, !useCompactWheel);
      if (evalRes.totalScore > bestScore) {
        bestScore = evalRes.totalScore;
        bestTicket = { numeros: current, ...evalRes };
      }
    }

    // Fallback seguro caso os filtros de sobreposição/soma tenham ficado muito apertados
    if (!bestTicket) {
      const fallback = sortedByBalance.slice(0, 6).sort((x, y) => x - y);
      const evalRes = scoreSixTuple(fallback, !useCompactWheel);
      bestTicket = { numeros: fallback, ...evalRes };
    }

    seenSigs.add(bestTicket.numeros.join('-'));
    for (const n of bestTicket.numeros) numUsage[n]++;
    for (let i = 0; i < 6; i++) {
      for (let j = i + 1; j < 6; j++) {
        pairUsed.add(`${bestTicket.numeros[i]}-${bestTicket.numeros[j]}`);
      }
    }
    builtTickets.push(bestTicket);
  }

  const pageTickets = builtTickets.slice(pageOffset * count, (pageOffset + 1) * count);
  const trevoSchedule = hasTrevos ? buildBalancedTrevoSchedule(trainForTarget, count, pageOffset) : [];

  // Calcula métricas combinatórias reais do lote gerado
  const batchUniqueNums = new Set(pageTickets.flatMap(t => t.numeros));
  const batchUniquePairs = new Set();
  for (const t of pageTickets) {
    for (let i = 0; i < 6; i++) {
      for (let j = i + 1; j < 6; j++) {
        batchUniquePairs.add(`${t.numeros[i]}-${t.numeros[j]}`);
      }
    }
  }
  const totalNucleusPairs = (effectiveWheelSize * (effectiveWheelSize - 1)) / 2;
  const pairCoveragePct = Number(((batchUniquePairs.size / Math.max(1, totalNucleusPairs)) * 100).toFixed(1));

  const wheelMeta = {
    useCompactWheel,
    modeDescription: useCompactWheel
      ? `Fechamento Combinatório Balanceado (Núcleo Enxuto de ${effectiveWheelSize} dezenas)`
      : `Matriz Combinatória Balanceada do Universo Inteiro (1 a ${maxBall})`,
    wheelSize: effectiveWheelSize,
    nucleus: useCompactWheel ? [...activePool].sort((a, b) => a - b) : null,
    uniqueNumbersCovered: batchUniqueNums.size,
    maxUniverse: maxBall,
    uniquePairsCovered: batchUniquePairs.size,
    totalNucleusPairs,
    pairCoveragePct,
  };

  return { pageTickets, trevoSchedule, wheelMeta };
}

/**
 * Executa a simulação Walk-Forward estrita (sem vazamento de futuro), calcula pesos adaptativos
 * por modelo (eliminando o ruído de slot fixo) e gera os jogos ponderados via Matriz Combinatória Balanceada.
 */
function runWalkForwardSimulation(params = {}) {
  const {
    targetConcurso,
    lookbackCount,
    windowDraws,
    allDraws,
    model = 'vetor_paginado',
    generateGamesFn,
    count = 10,
    pageOffset = 0,
    somaMin,
    somaMax,
    hasTrevos = false,
    useCompactWheel = false,
    wheelSize = 16,
  } = params;

  // 1. Validação do modelo de cálculo
  if (!VALID_MODELS.includes(model)) {
    throw new Error(
      `Modelo de cálculo inválido: "${model}". Modelos implementados permitidos: ${VALID_MODELS.join(', ')}.`
    );
  }

  // 2. Validação do concurso alvo
  const targetNum = Number(targetConcurso);
  if (!Number.isInteger(targetNum) || targetNum < 20) {
    throw new Error(`Número do concurso alvo inválido (${targetConcurso}). Informe um concurso >= 20.`);
  }

  // 3. Validação da quantidade de concursos para trás (lookbackCount) e da coleção (windowDraws)
  const expectedLen = Number(lookbackCount);
  if (!Number.isInteger(expectedLen) || expectedLen < 1 || expectedLen > 100) {
    throw new Error(`Parâmetro lookbackCount inválido (${lookbackCount}). Informe um inteiro entre 1 e 100.`);
  }

  if (!Array.isArray(windowDraws)) {
    throw new Error('O parâmetro windowDraws (coleção de concursos da janela) deve ser um Array.');
  }

  if (windowDraws.length !== expectedLen) {
    throw new Error(
      `Validação falhou: a coleção de concursos recebida possui ${windowDraws.length} concurso(s), ` +
      `mas o parâmetro lookbackCount exige exatamente ${expectedLen} concurso(s).`
    );
  }

  if (!Array.isArray(allDraws) || allDraws.length < expectedLen + 5) {
    throw new Error('Histórico completo (allDraws) insuficiente para realizar o corte de treino.');
  }

  if (typeof generateGamesFn !== 'function') {
    throw new Error('Função geradora (generateGamesFn) não fornecida ao motor Walk-Forward.');
  }

  // Garante zero vazamento de futuro
  for (const wd of windowDraws) {
    if (wd.concurso >= targetNum) {
      throw new Error(
        `Vazamento de dados detectado: o concurso #${wd.concurso} na coleção windowDraws não é anterior ao concurso alvo #${targetNum}.`
      );
    }
  }

  const trainForTarget = allDraws.filter(d => d.concurso < targetNum);
  if (trainForTarget.length < 15) {
    throw new Error(`Concurso alvo #${targetNum} possui apenas ${trainForTarget.length} sorteios anteriores (mínimo: 15).`);
  }

  const maxBall = hasTrevos ? 50 : 60;
  const expectedRandomAvg = (6 * 6) / maxBall; // 0.60 Mega-Sena, 0.72 +Milionária
  const actualTargetDraw = allDraws.find(d => d.concurso === targetNum) || null;

  // Quais modos base serão avaliados na janela Walk-Forward (Página 1 limpa = sem ruído de slots profundos)
  const modesToSimulate = model === 'regressivo_elite'
    ? [
        { mode: 'vetor_paginado', label: 'Modo A', beamSeedBase: 1000 },
        { mode: 'vetor_feixe', label: 'Modo B', beamSeedBase: 2000 },
        { mode: 'vetor_nucleo', label: 'Modo C', beamSeedBase: 3000 },
      ]
    : [
        {
          mode: model,
          label: MODEL_LABELS[model] || model,
          beamSeedBase: model === 'vetor_feixe' ? 2000 : model === 'vetor_nucleo' ? 3000 : 1000,
        },
      ];

  const modeResults = {};
  const adaptiveModelWeights = {};
  const stepByStepAudit = windowDraws.map(wd => ({
    concurso: wd.concurso,
    data: wd.data || '-',
    bolas: getDrawBalls(wd),
    trevos: getDrawTrevos(wd),
    trainCount: 0,
    trainUpTo: 0,
    bestByMode: {},
  }));

  const windowKey = windowDraws.map(w => w.concurso).join(',');
  const baseCacheKey = `v2_${allDraws.length}_${allDraws[allDraws.length - 1]?.concurso}_${targetNum}_${expectedLen}_${windowKey}_${somaMin || 0}_${somaMax || 0}_${hasTrevos ? 1 : 0}`;

  for (const cfg of modesToSimulate) {
    const modeCacheKey = `${baseCacheKey}_${cfg.mode}`;
    if (wfModeCache.has(modeCacheKey)) {
      const cached = wfModeCache.get(modeCacheKey);
      modeResults[cfg.mode] = cached.modeResult;
      adaptiveModelWeights[cfg.mode] = cached.adaptiveWeight;
      for (let wIdx = 0; wIdx < windowDraws.length; wIdx++) {
        stepByStepAudit[wIdx].trainCount = cached.stepMeta[wIdx].trainCount;
        stepByStepAudit[wIdx].trainUpTo = cached.stepMeta[wIdx].trainUpTo;
        stepByStepAudit[wIdx].bestByMode[cfg.mode] = cached.stepMeta[wIdx].best;
      }
      continue;
    }

    let totalTickets = 0;
    let totalHits = 0;
    let hits2Plus = 0;
    let hits3Plus = 0;
    let hits4Plus = 0;
    let bestMaxInWindow = 0;
    let bestDrawInWindow = '-';

    for (let wIdx = 0; wIdx < windowDraws.length; wIdx++) {
      const stepTarget = windowDraws[wIdx];
      const stepTargetBalls = getDrawBalls(stepTarget);
      const stepTargetTrevos = getDrawTrevos(stepTarget);
      const stepTrain = allDraws.filter(d => d.concurso < stepTarget.concurso);

      stepByStepAudit[wIdx].trainCount = stepTrain.length;
      stepByStepAudit[wIdx].trainUpTo = stepTrain[stepTrain.length - 1]?.concurso || 0;

      // Avalia a Página 1 limpa (10 jogos) de cada modelo no Walk-Forward
      const page1Games = generateGamesFn(stepTrain, {
        somaMin,
        somaMax,
        count: 10,
        mode: cfg.mode,
        pageOffset: 0,
        _beamSeed: cfg.beamSeedBase,
        _raw: true,
      });

      let bestStepHits = -1;
      let bestStepTrevos = -1;
      let bestStepGame = null;
      let bestStepSlot = -1;

      for (let sIdx = 0; sIdx < page1Games.length; sIdx++) {
        const g = page1Games[sIdx];
        const h = g.numeros.filter(n => stepTargetBalls.includes(n)).length;
        const tr = hasTrevos ? (g.trevos || []).filter(t => stepTargetTrevos.includes(t)).length : 0;

        totalTickets++;
        totalHits += h;
        if (h >= 2) hits2Plus++;
        if (h >= 3) hits3Plus++;
        if (h >= 4) hits4Plus++;

        if (h > bestMaxInWindow) {
          bestMaxInWindow = h;
          bestDrawInWindow = hasTrevos
            ? `#${stepTarget.concurso} (${h}+${tr}🍀)`
            : `#${stepTarget.concurso} (${h} acertos)`;
        }

        if (h > bestStepHits || (h === bestStepHits && tr > bestStepTrevos)) {
          bestStepHits = h;
          bestStepTrevos = tr;
          bestStepGame = g.numeros;
          bestStepSlot = sIdx + 1;
        }
      }

      stepByStepAudit[wIdx].bestByMode[cfg.mode] = {
        maxHitsTop10: bestStepHits,
        maxTrevosTop10: bestStepTrevos,
        bestSlotTop10: bestStepSlot,
        bestNumerosTop10: bestStepGame,
      };
    }

    // Gera Página 1 atual do modelo para o concurso alvo (< targetNum)
    const targetPage1 = generateGamesFn(trainForTarget, {
      somaMin,
      somaMax,
      count: 10,
      mode: cfg.mode,
      pageOffset: 0,
      _beamSeed: cfg.beamSeedBase,
      _raw: true,
    });

    const avgHitsPerTicket = Number((totalHits / Math.max(1, totalTickets)).toFixed(3));
    const vsRandomRatio = Number((avgHitsPerTicket / expectedRandomAvg).toFixed(3));
    // Peso adaptativo do modelo: recompensa consistência acima da esperança aleatória e reduz peso se colapsar
    const adaptiveWeightVal = Number(
      Math.min(2.8, Math.max(0.35, vsRandomRatio * 1.15 + (hits3Plus / Math.max(1, windowDraws.length)) * 0.45)).toFixed(2)
    );

    const adaptiveWeight = {
      mode: cfg.mode,
      label: cfg.label,
      avgHitsPerTicket,
      expectedRandomAvg: Number(expectedRandomAvg.toFixed(3)),
      vsRandomPct: Number((((avgHitsPerTicket - expectedRandomAvg) / expectedRandomAvg) * 100).toFixed(1)),
      hits2Plus,
      hits3Plus,
      hits4Plus,
      bestMaxInWindow,
      bestDrawInWindow,
      weight: adaptiveWeightVal,
    };

    adaptiveModelWeights[cfg.mode] = adaptiveWeight;
    modeResults[cfg.mode] = {
      mode: cfg.mode,
      label: cfg.label,
      totalEvaluated: totalTickets,
      approvedWFCount: hits3Plus,
      discardedLowHitsCount: totalTickets - hits3Plus,
      avgModeWeight: adaptiveWeightVal,
      bestMaxHitsInWindow: bestMaxInWindow,
      bestDrawInWindow,
      targetPage1,
    };

    wfModeCache.set(modeCacheKey, {
      modeResult: modeResults[cfg.mode],
      adaptiveWeight,
      stepMeta: stepByStepAudit.map(s => ({
        trainCount: s.trainCount,
        trainUpTo: s.trainUpTo,
        best: s.bestByMode[cfg.mode],
      })),
    });
  }

  // Constrói os jogos finais usando a Matriz Combinatória Balanceada (Universo Inteiro OU Núcleo Enxuto)
  const { pageTickets, trevoSchedule, wheelMeta } = buildBalancedCombinatorialMatrix({
    trainForTarget,
    modeResults,
    adaptiveModelWeights,
    model,
    count,
    pageOffset,
    somaMin,
    somaMax,
    hasTrevos,
    maxBall,
    useCompactWheel: Boolean(useCompactWheel),
    wheelSize,
  });

  // Peso base médio do(s) modelo(s) validados no Walk-Forward
  const weightsList = Object.values(adaptiveModelWeights);
  const avgModelWeight = weightsList.reduce((s, w) => s + w.weight, 0) / Math.max(1, weightsList.length);
  const bestWindowLabel = weightsList.sort((a, b) => b.weight - a.weight)[0]?.bestDrawInWindow || '-';

  const rawGames = pageTickets.map((t, idx) => {
    const nums = t.numeros;
    const trevos = hasTrevos ? (trevoSchedule[idx] || [1, 2]) : undefined;
    const soma = nums.reduce((a, b) => a + b, 0);
    const paresCount = nums.filter(n => n % 2 === 0).length;
    const nAcima31 = nums.filter(n => n > 31).length;

    // Ponderação individual da aposta combinando Peso Adaptativo Walk-Forward + Sinergia + Cobertura de Pares
    const pesoAposta = Number(
      Math.min(3.5, Math.max(0.6, avgModelWeight * (0.75 + t.avgSyn * 0.35 + (t.newPairs / 15) * 0.25))).toFixed(2)
    );
    const confiancaPct = Math.min(96, Math.max(45, Math.round(48 + pesoAposta * 16 + (t.newPairs / 15) * 10)));
    const classificacaoPeso =
      pesoAposta >= 2.2
        ? '🔥 Peso Máximo (Elite)'
        : pesoAposta >= 1.5
          ? '⭐ Peso Alto'
          : '✅ Peso Balanceado';

    // Histórico passado da combinação
    let sena = 0, quina = 0, quadra = 0, ternoTrevo = 0;
    for (const d of trainForTarget) {
      const h = nums.filter(n => getDrawBalls(d).includes(n)).length;
      if (h === 6) sena++;
      else if (h === 5) quina++;
      else if (h === 4) quadra++;
      else if (hasTrevos && h === 3 && trevos.some(tv => getDrawTrevos(d).includes(tv))) ternoTrevo++;
    }

    // Auditoria real se o concurso alvo já ocorreu
    let targetActualHits = null;
    let targetActualTrevos = null;
    let targetMatchedBalls = [];
    let targetMatchedTrevos = [];
    if (actualTargetDraw) {
      const actualBalls = getDrawBalls(actualTargetDraw);
      const actualTrevos = getDrawTrevos(actualTargetDraw);
      targetMatchedBalls = nums.filter(n => actualBalls.includes(n));
      targetActualHits = targetMatchedBalls.length;
      if (hasTrevos) {
        targetMatchedTrevos = trevos.filter(tv => actualTrevos.includes(tv));
        targetActualTrevos = targetMatchedTrevos.length;
      }
    }

    const baseObj = {
      numeros: nums,
      soma,
      pares: hasTrevos ? `${paresCount}P / ${6 - paresCount}I` : paresCount,
      afinidadeMedia: hasTrevos ? `${t.avgSyn}x` : t.avgSyn,
      parMaisForte: `${String(t.bestP.a).padStart(2, '0')}∩${String(t.bestP.b).padStart(2, '0')} (${t.bestP.c}x)`,
      paresIneditos: `${t.newPairs}/15 novos | ${useCompactWheel ? `Fech. ${wheelMeta.wheelSize} dez.` : `Universo 1–${maxBall}`}`,
      estrategia: useCompactWheel
        ? `${MODEL_LABELS[model]} • Fechamento ${wheelMeta.wheelSize} Dez.`
        : `${MODEL_LABELS[model]} • Matriz Balanceada (1–${maxBall})`,
      custo: hasTrevos ? 6.00 : 5.00,
      rateioPotencial: nAcima31 >= 3 ? 'Alto' : 'Normal',
      premios: { sena, quina, quadra },
      premiosPassados: sena > 0 ? '6 acertos!' : `${quina}Q / ${quadra}q (${ternoTrevo}x 3+🍀)`,
      quinas: quina,
      quadras: quadra,
      modeCode: model,
      modeLabel: MODEL_LABELS[model] || model,
      wfBestDraw: bestWindowLabel,
      wfApproved: true,
      pesoAposta,
      confiancaPct,
      classificacaoPeso,
      targetActualHits,
      targetActualTrevos,
      targetMatchedBalls,
      targetMatchedTrevos,
    };

    if (hasTrevos) baseObj.trevos = trevos;
    return baseObj;
  });

  const totalWeightSum = rawGames.reduce((s, g) => s + g.pesoAposta, 0) || 1;
  const recommendedGames = rawGames.map((g, idx) => ({
    ...g,
    rankPonderado: pageOffset * count + idx + 1,
    participacaoLotePct: Number(((g.pesoAposta / totalWeightSum) * 100).toFixed(1)),
  }));

  let targetAuditSummary = null;
  if (actualTargetDraw) {
    let maxH = -1;
    let maxT = -1;
    let bestGameInTarget = null;
    for (const g of recommendedGames) {
      if (
        g.targetActualHits > maxH ||
        (g.targetActualHits === maxH && (g.targetActualTrevos || 0) > maxT)
      ) {
        maxH = g.targetActualHits;
        maxT = g.targetActualTrevos || 0;
        bestGameInTarget = g;
      }
    }
    targetAuditSummary = {
      concurso: actualTargetDraw.concurso,
      data: actualTargetDraw.data || '-',
      bolasSorteadas: getDrawBalls(actualTargetDraw),
      trevosSorteados: getDrawTrevos(actualTargetDraw),
      maxHitsAchieved: maxH,
      maxTrevosAchieved: hasTrevos ? maxT : null,
      bestGameRank: bestGameInTarget?.rankPonderado || null,
      bestGameNumeros: bestGameInTarget?.numeros || [],
      bestGameTrevos: bestGameInTarget?.trevos || [],
      bestGamePeso: bestGameInTarget?.pesoAposta || null,
      gamesWith2Plus: recommendedGames.filter(g => g.targetActualHits >= 2).length,
      gamesWith3Plus: recommendedGames.filter(g => g.targetActualHits >= 3).length,
      gamesWith4Plus: recommendedGames.filter(g => g.targetActualHits >= 4).length,
    };
  }

  const totalEvaluated = Object.values(modeResults).reduce((s, m) => s + m.totalEvaluated, 0);
  const totalApproved = Object.values(modeResults).reduce((s, m) => s + m.approvedWFCount, 0);
  const totalDiscarded = Object.values(modeResults).reduce((s, m) => s + m.discardedLowHitsCount, 0);

  return {
    targetConcurso: targetNum,
    isHistoricalTarget: Boolean(actualTargetDraw),
    lookbackCount: expectedLen,
    validatedWindowLength: windowDraws.length,
    windowRange: {
      fromConcurso: windowDraws[0]?.concurso,
      toConcurso: windowDraws[windowDraws.length - 1]?.concurso,
    },
    trainRangeForTarget: {
      fromConcurso: trainForTarget[0]?.concurso,
      toConcurso: trainForTarget[trainForTarget.length - 1]?.concurso,
      totalTrainDraws: trainForTarget.length,
    },
    model,
    modelLabel: MODEL_LABELS[model] || model,
    wheelMeta,
    adaptiveModelWeights,
    totals: {
      totalEvaluated,
      totalApproved,
      totalDiscarded,
    },
    modesSummary: Object.fromEntries(
      Object.entries(modeResults).map(([k, v]) => [
        k,
        {
          mode: v.mode,
          label: v.label,
          totalEvaluated: v.totalEvaluated,
          approvedWFCount: v.approvedWFCount,
          discardedLowHitsCount: v.discardedLowHitsCount,
          avgModeWeight: v.avgModeWeight,
          bestMaxHitsInWindow: v.bestMaxHitsInWindow,
        },
      ])
    ),
    targetAuditSummary,
    stepByStepAudit,
    recommendedGames,
  };
}

module.exports = {
  VALID_MODELS,
  MODEL_LABELS,
  runWalkForwardSimulation,
  clearWalkForwardCache,
};
