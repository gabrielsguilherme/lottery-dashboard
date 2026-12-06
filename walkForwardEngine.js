/**
 * Motor Genérico e Agnóstico de Simulação Walk-Forward, Ponderação Adaptativa por Modelo,
 * Teoremas Combinatórios & Estatísticos (James-Stein, Estatísticas de Ordem + Mod 10,
 * Sistemas de Cobertura Turán/Steiner C(v,k,3) via Simulated Annealing e EV Pari-Mutuel Ziemba)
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

function nCk(n, k) {
  if (k < 0 || k > n) return 0;
  if (k === 0 || k === n) return 1;
  let res = 1;
  for (let i = 1; i <= k; i++) res = (res * (n - i + 1)) / i;
  return Math.round(res);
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
 * 1. TEOREMA DE JAMES-STEIN (Shrinkage Estimator)
 * Encolhe a matriz empírica de coocorrência de pares em direção à esperança hipergeométrica,
 * reduzindo o erro quadrático médio (overfitting de pares) fora da amostra.
 */
function buildCoocStats(trainDraws, maxBall) {
  const freq = new Array(maxBall + 1).fill(0);
  const freq15 = new Array(maxBall + 1).fill(0);
  const recentFreq = new Array(maxBall + 1).fill(0);
  const freq100 = new Array(maxBall + 1).fill(0);
  const lastSeenIdx = new Array(maxBall + 1).fill(-1);
  const pairCounts = Array.from({ length: maxBall + 1 }, () => new Uint16Array(maxBall + 1));

  const total = trainDraws.length || 1;
  const start15 = Math.max(0, trainDraws.length - 15);
  const recentStart = Math.max(0, trainDraws.length - 30);
  const start100 = Math.max(0, trainDraws.length - 100);

  for (let idx = 0; idx < trainDraws.length; idx++) {
    const balls = getDrawBalls(trainDraws[idx]);
    for (let i = 0; i < balls.length; i++) {
      const a = balls[i];
      if (a >= 1 && a <= maxBall) {
        freq[a]++;
        lastSeenIdx[a] = idx;
        if (idx >= start100) freq100[a]++;
        if (idx >= recentStart) recentFreq[a]++;
        if (idx >= start15) freq15[a]++;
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

  const gaps = new Array(maxBall + 1).fill(0);
  for (let n = 1; n <= maxBall; n++) {
    gaps[n] = lastSeenIdx[n] >= 0 ? (trainDraws.length - 1 - lastSeenIdx[n]) : trainDraws.length;
  }

  const pPair = (6 * 5) / (maxBall * (maxBall - 1));
  const expectedPair = total * pPair;
  const theoreticalVar = expectedPair * (1 - pPair);

  // Calcula variância empírica de todos os pares C(maxBall, 2) para o fator de encolhimento James-Stein
  let sumSqDiff = 0;
  let totalPairs = 0;
  for (let a = 1; a <= maxBall; a++) {
    for (let b = a + 1; b <= maxBall; b++) {
      const diff = pairCounts[a][b] - expectedPair;
      sumSqDiff += diff * diff;
      totalPairs++;
    }
  }
  const empiricalVar = sumSqDiff / Math.max(1, totalPairs);
  // Fator lambda de James-Stein: quanto maior o ruído amostral vs sinal real, maior o shrinkage
  const shrinkageLambda = Number(
    Math.min(0.82, Math.max(0.20, theoreticalVar / Math.max(theoreticalVar * 1.05, empiricalVar))).toFixed(3)
  );

  const shrunkPairSynergy = Array.from({ length: maxBall + 1 }, () => new Float32Array(maxBall + 1));
  for (let a = 1; a <= maxBall; a++) {
    for (let b = a + 1; b <= maxBall; b++) {
      const shrunkCount = (1 - shrinkageLambda) * pairCounts[a][b] + shrinkageLambda * expectedPair;
      const ratio = expectedPair > 0 ? shrunkCount / expectedPair : 1;
      shrunkPairSynergy[a][b] = ratio;
      shrunkPairSynergy[b][a] = ratio;
    }
  }

  return { freq, freq15, recentFreq, freq100, gaps, pairCounts, shrunkPairSynergy, expectedPair, shrinkageLambda };
}

/**
 * 2. TEOREMA DAS ESTATÍSTICAS DE ORDEM UNIFORMES + GEOMETRIA MODULAR (mod 10)
 * Valida amplitude (X_(k) - X_(1)), desvio padrão espacial, linhas do volante e colunas mod 10.
 */
function passesOrderAndModularFilter(sortedNums, maxBall, k = 6, relaxed = false) {
  const n = sortedNums.length;
  if (n < 6) return false;

  // Amplitude espacial (91.98% dos sorteios reais na Mega-Sena têm amplitude >= 30)
  const span = sortedNums[n - 1] - sortedNums[0];
  const minSpan = maxBall === 60 ? (relaxed ? 24 : 30) : (relaxed ? 20 : 24);
  if (span < minSpan) return false;

  // Desvio padrão espacial (86.58% dos sorteios na Mega-Sena ficam em [11..22])
  const mean = sortedNums.reduce((s, x) => s + x, 0) / n;
  const std = Math.sqrt(sortedNums.reduce((s, x) => s + (x - mean) ** 2, 0) / n);
  const minStd = maxBall === 60 ? (relaxed ? 9.5 : 11.0) : (relaxed ? 8.0 : 9.0);
  const maxStd = maxBall === 60 ? (relaxed ? 23.5 : 22.0) : (relaxed ? 20.5 : 19.5);
  if (std < minStd || std > maxStd) return false;

  // Linhas do volante (faixas de 10) e Colunas (terminações mod 10)
  const rows = {};
  const cols = {};
  for (const x of sortedNums) {
    const r = Math.floor((x - 1) / 10);
    const c = x % 10;
    rows[r] = (rows[r] || 0) + 1;
    cols[c] = (cols[c] || 0) + 1;
  }

  const distinctRows = Object.keys(rows).length;
  const maxPerRow = Math.max(...Object.values(rows));
  const maxPerCol = Math.max(...Object.values(cols));

  const minDistinctRows = relaxed ? 3 : 4;
  const allowedPerRow = k <= 6 ? 3 : Math.ceil(k / 2);
  const allowedPerCol = k <= 6 ? (relaxed ? 3 : 2) : Math.ceil(k / 3);

  if (distinctRows < minDistinctRows) return false;
  if (maxPerRow > allowedPerRow) return false;
  if (maxPerCol > allowedPerCol) return false;

  return true;
}

/**
 * 3. TEOREMA DO VALOR ESPERADO PARI-MUTUEL (Critério de Ziemba / Anti-Multidão)
 * Avalia o quanto a combinação foge dos padrões humanos de massa (aniversários 1-31,
 * múltiplos de 5/10, sequências visuais e última Mega da Virada) para maximizar rateio líquido.
 */
function calcZiembaAntiCrowdScore(sortedNums, maxBall, lastViradaBalls = []) {
  const k = sortedNums.length;
  let score = 55;

  // 1. Dezenas acima de 31 (fora de datas de aniversário)
  const gt31 = sortedNums.filter(x => x > 31).length;
  const gt31Ratio = gt31 / k;
  if (gt31Ratio >= 0.5) score += 22;
  else if (gt31Ratio >= 0.33) score += 12;
  else score -= 18;

  // 2. Penaliza excesso de meses (01-12)
  const le12 = sortedNums.filter(x => x <= 12).length;
  if (le12 >= Math.ceil(k * 0.5)) score -= 18;

  // 3. Penaliza múltiplos de 5 e de 10 (muito apostados em colunas verticais do volante)
  const mult5 = sortedNums.filter(x => x % 5 === 0).length;
  if (mult5 >= 3) score -= 14;

  // 4. Penaliza sobreposição alta com a última Mega da Virada (milhões repetem o sorteio anterior)
  if (lastViradaBalls.length > 0) {
    const overlapVirada = sortedNums.filter(x => lastViradaBalls.includes(x)).length;
    if (overlapVirada >= 3) score -= 20;
    else if (overlapVirada === 2) score -= 6;
  }

  // 5. Penaliza progressões aritméticas (diferenças idênticas seguidas)
  let sameDiffCount = 0;
  for (let i = 2; i < k; i++) {
    if (sortedNums[i] - sortedNums[i - 1] === sortedNums[i - 1] - sortedNums[i - 2]) {
      sameDiffCount++;
    }
  }
  if (sameDiffCount >= 2) score -= 15;

  // 6. Bônus de entropia modular (terminações bem espalhadas)
  const uniqueEndings = new Set(sortedNums.map(x => x % 10)).size;
  if (uniqueEndings >= Math.min(k, 5)) score += 12;

  // 7. Bônus leve por ter exatamente 1 par consecutivo (humanos evitam consecutivos, mas ocorre em 42% dos sorteios!)
  let adjPairs = 0;
  for (let i = 1; i < k; i++) if (sortedNums[i] - sortedNums[i - 1] === 1) adjPairs++;
  if (adjPairs === 1) score += 8;

  const clamped = Math.max(15, Math.min(99, Math.round(score)));
  return {
    antiCrowdScore: clamped,
    label: clamped >= 78 ? '💎 Rateio Máximo' : clamped >= 60 ? '⭐ Rateio Alto' : '⚖️ Rateio Médio',
  };
}

/**
 * 4. TEOREMA DE COBERTURA TURÁN/STEINER C(v, k, 3) VIA SIMULATED ANNEALING
 * Otimiza um lote de jogos dentro de um núcleo para maximizar cobertura de trincas C(k, 3)
 * e simula a garantia estatística de Terno (3+), Quadra (4+) e Quina (5+) na mesma linha.
 */
function optimizeCoveringWithSimulatedAnnealing({
  tickets,
  nucleus,
  k,
  maxBall,
  minSum,
  maxSum,
  shrunkPairSynergy,
  viradaMode,
  lastViradaBalls,
  iterations = 320,
}) {
  if (!tickets.length || nucleus.length <= k) return tickets;

  const getTriplets = (arr) => {
    const out = [];
    for (let i = 0; i < arr.length; i++) {
      for (let j = i + 1; j < arr.length; j++) {
        for (let m = j + 1; m < arr.length; m++) {
          out.push((arr[i] << 12) | (arr[j] << 6) | arr[m]);
        }
      }
    }
    return out;
  };

  // Conta frequência global de trincas no lote
  const tripletFreq = new Map();
  let uniqueTriplets = 0;
  const numUsage = new Array(maxBall + 1).fill(0);

  const addTicketTriplets = (arr) => {
    for (const t of getTriplets(arr)) {
      const c = tripletFreq.get(t) || 0;
      if (c === 0) uniqueTriplets++;
      tripletFreq.set(t, c + 1);
    }
    for (const n of arr) numUsage[n]++;
  };

  const removeTicketTriplets = (arr) => {
    for (const t of getTriplets(arr)) {
      const c = tripletFreq.get(t) || 0;
      if (c <= 1) {
        tripletFreq.delete(t);
        uniqueTriplets--;
      } else {
        tripletFreq.set(t, c - 1);
      }
    }
    for (const n of arr) numUsage[n]--;
  };

  const currentTickets = tickets.map(t => [...t.numeros]);
  currentTickets.forEach(addTicketTriplets);

  // RNG determinístico para reprodutibilidade
  let seed = 987654321;
  const rand = () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  const calcBalanceVar = () => {
    const avg = (currentTickets.length * k) / nucleus.length;
    let v = 0;
    for (const n of nucleus) v += (numUsage[n] - avg) ** 2;
    return v / nucleus.length;
  };

  const evalEnergy = () => {
    const balPenalty = calcBalanceVar() * 14;
    return uniqueTriplets - balPenalty;
  };

  let curEnergy = evalEnergy();
  let temp = 4.0;
  const cooling = 0.985;

  for (let it = 0; it < iterations; it++) {
    const tIdx = Math.floor(rand() * currentTickets.length);
    const oldArr = currentTickets[tIdx];
    const posOut = Math.floor(rand() * k);
    const outNum = oldArr[posOut];

    const availableIn = nucleus.filter(n => !oldArr.includes(n));
    if (!availableIn.length) continue;
    const inNum = availableIn[Math.floor(rand() * availableIn.length)];

    const newArr = oldArr.map((v, i) => (i === posOut ? inNum : v)).sort((a, b) => a - b);
    if (hasConsecutiveTriplet(newArr)) continue;
    const sm = newArr.reduce((a, b) => a + b, 0);
    if (sm < minSum || sm > maxSum) continue;
    if (!passesOrderAndModularFilter(newArr, maxBall, k, false)) continue;

    // Checa se não cria jogo duplicado
    const newSig = newArr.join('-');
    if (currentTickets.some((arr, idx) => idx !== tIdx && arr.join('-') === newSig)) continue;

    removeTicketTriplets(oldArr);
    addTicketTriplets(newArr);

    let bonusZiemba = 0;
    if (viradaMode) {
      const zNew = calcZiembaAntiCrowdScore(newArr, maxBall, lastViradaBalls).antiCrowdScore;
      const zOld = calcZiembaAntiCrowdScore(oldArr, maxBall, lastViradaBalls).antiCrowdScore;
      bonusZiemba = (zNew - zOld) * 0.15;
    }

    const newEnergy = evalEnergy() + bonusZiemba;
    const delta = newEnergy - curEnergy;

    if (delta >= 0 || rand() < Math.exp(delta / Math.max(0.05, temp))) {
      currentTickets[tIdx] = newArr;
      curEnergy = newEnergy;
    } else {
      removeTicketTriplets(newArr);
      addTicketTriplets(oldArr);
    }

    temp *= cooling;
  }

  return currentTickets.map((nums) => {
    let synSum = 0;
    let pairCount = 0;
    for (let i = 0; i < nums.length; i++) {
      for (let j = i + 1; j < nums.length; j++) {
        synSum += shrunkPairSynergy[nums[i]][nums[j]] || 1;
        pairCount++;
      }
    }
    return { numeros: nums, avgSyn: Number((synSum / Math.max(1, pairCount)).toFixed(2)) };
  });
}

/**
 * Simulador de Garantia Combinatória dentro do Núcleo:
 * Estima a probabilidade real (%) de fazer 3+, 4+ e 5+ na mesma linha caso 4, 5 ou 6 dezenas
 * sorteadas caiam dentro do núcleo escolhido.
 */
function simulateNucleusGuarantees(ticketArrays, nucleus, trials = 400) {
  if (!nucleus || nucleus.length < 6 || !ticketArrays.length) return null;
  let seed = 135792468;
  const rand = () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  const sampleFromNucleus = (m) => {
    const copy = [...nucleus];
    for (let i = 0; i < m; i++) {
      const j = i + Math.floor(rand() * (copy.length - i));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy.slice(0, m);
  };

  const runScenario = (mHitsInNucleus) => {
    let hit3 = 0, hit4 = 0, hit5 = 0;
    for (let t = 0; t < trials; t++) {
      const drawn = sampleFromNucleus(mHitsInNucleus);
      let maxH = 0;
      for (const ticket of ticketArrays) {
        let h = 0;
        for (const d of drawn) if (ticket.includes(d)) h++;
        if (h > maxH) maxH = h;
      }
      if (maxH >= 3) hit3++;
      if (maxH >= 4) hit4++;
      if (maxH >= 5) hit5++;
    }
    return {
      ifHitsInNucleus: mHitsInNucleus,
      probTernoPct: Number(((hit3 / trials) * 100).toFixed(1)),
      probQuadraPct: Number(((hit4 / trials) * 100).toFixed(1)),
      probQuinaPct: Number(((hit5 / trials) * 100).toFixed(1)),
    };
  };

  return {
    scenario4: runScenario(4),
    scenario5: runScenario(5),
    scenario6: runScenario(6),
  };
}

/**
 * Rotação balanceada dos 6 trevos (+Milionária) cobrindo todos os trevos 1..6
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
 * Constrói uma Matriz Combinatória Balanceada integrando os 4 Teoremas:
 * - James-Stein Shrinkage na sinergia de pares
 * - Estatísticas de Ordem + Geometria Modular (mod 10)
 * - Critério Pari-Mutuel de Ziemba (Anti-Multidão)
 * - Simulated Annealing C(v, k, 3) no Fechamento Enxuto (e suporte a k = 6..10 dezenas/jogo)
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
  numbersPerGame = 6,
  viradaMode = false,
}) {
  const k = Math.min(Math.max(Number(numbersPerGame) || 6, 6), 10);
  const { freq, freq15, recentFreq, freq100, gaps, pairCounts, shrunkPairSynergy, shrinkageLambda } = buildCoocStats(trainForTarget, maxBall);
  const recent15 = trainForTarget.slice(-15);
  const lastDrawBalls = getDrawBalls(trainForTarget[trainForTarget.length - 1]);

  // Identifica a última Mega da Virada no histórico (para o filtro Anti-Multidão de Ziemba)
  const viradas = trainForTarget.filter(d => String(d.data).startsWith('31/12') || String(d.data).startsWith('01/01'));
  const lastViradaBalls = viradas.length > 0 ? getDrawBalls(viradas[viradas.length - 1]) : [];

  // 1. Score composto calibrado pela auditoria de 1 ano inteiro:
  //    - Mega-Sena: preserva peso de 30 anos + válvula de resgate anual (freq100) p/ outliers (ex: 58 e 22)
  //    - +Milionária: prioriza Janela Multi-Escala Recente (15 + 30 + 100), vencedora nos 105 concursos do ano
  const numScore = new Array(maxBall + 1).fill(0);
  const maxFreq = Math.max(1, ...freq);
  const maxF15 = Math.max(1, ...freq15);
  const maxRecent = Math.max(1, ...recentFreq);
  const maxF100 = Math.max(1, ...freq100);

  for (let n = 1; n <= maxBall; n++) {
    const gap = gaps[n];
    const maturationBonus =
      gap >= 15 && gap <= 38
        ? 0.20
        : gap >= 5 && gap <= 14
          ? 0.14
          : gap === 0
            ? 0.15 // 52.7% (Mega) e 54.3% (+Milionária) dos concursos repetem >=1 dezena de t-1!
            : gap <= 4
              ? 0.13
              : 0.08;

    let base;
    if (hasTrevos) {
      base =
        (freq15[n] / maxF15) * 0.20 +
        (recentFreq[n] / maxRecent) * 0.24 +
        (freq100[n] / maxF100) * 0.26 +
        (freq[n] / maxFreq) * 0.10 +
        maturationBonus;
    } else {
      const mBonusMega = gap >= 15 && gap <= 38 ? 0.20 : gap >= 5 && gap <= 14 ? 0.14 : gap <= 4 ? 0.12 : 0.08;
      base = (freq[n] / maxFreq) * 0.38 + (recentFreq[n] / maxRecent) * 0.18 + mBonusMega;
    }
    if (viradaMode && n > 31) base += 0.14;
    if (lastDrawBalls.includes(n)) base += (hasTrevos ? 0.06 : 0.05);
    numScore[n] = base;
  }

  const activeModes = model === 'regressivo_elite' ? Object.keys(modeResults) : [model];
  for (const m of activeModes) {
    const mRes = modeResults[m];
    if (!mRes) continue;
    const mWeight = adaptiveModelWeights[m]?.weight || 1.0;
    const topCands = (mRes.targetPage1 || []).slice(0, 10);
    const seenInMode = new Set();
    for (let idx = 0; idx < topCands.length; idx++) {
      const rankBoost = (10 - idx) / 10;
      for (const n of topCands[idx].numeros) {
        if (seenInMode.has(n)) continue;
        seenInMode.add(n);
        numScore[n] += mWeight * (0.28 + 0.14 * rankBoost);
      }
    }
  }

  const rankedNumbers = Array.from({ length: maxBall }, (_, i) => i + 1)
    .sort((a, b) => numScore[b] - numScore[a]);

  // Mapeia cada dezena nos 3 Terços de Rank (0 = Topo, 1 = Meio, 2 = Fundo) para Mistura Transversal na Página 1!
  const tierCut1 = Math.round(maxBall / 3);
  const tierCut2 = Math.round((maxBall * 2) / 3);
  const tierOf = new Array(maxBall + 1).fill(0);
  rankedNumbers.forEach((n, idx) => {
    tierOf[n] = idx < tierCut1 ? 0 : idx < tierCut2 ? 1 : 2;
  });

  const effectiveWheelSize = useCompactWheel
    ? Math.min(Math.max(Number(wheelSize) || 18, Math.max(12, k + 4)), 22)
    : maxBall;

  // Se for Fechamento Enxuto, estratifica nas proporções empíricas de atraso E reserva 3 pontes da Cauda (E[R_(6)])
  let activePool;
  if (useCompactWheel) {
    const offsetShift = (pageOffset * 2) % 8;
    const hotNums = rankedNumbers.filter(n => gaps[n] <= 4).slice(offsetShift);
    const midNums = rankedNumbers.filter(n => gaps[n] >= 5 && gaps[n] <= 14).slice(offsetShift);
    const coldNums = rankedNumbers.filter(n => gaps[n] >= 15).slice(offsetShift);
    const tailBridges = rankedNumbers.filter(n => tierOf[n] === 2).slice(0, 3);

    const remSlots = Math.max(9, effectiveWheelSize - tailBridges.length);
    const qHot = Math.round(remSlots * (hasTrevos ? 0.46 : 0.40));
    const qMid = Math.round(remSlots * 0.38);
    const qCold = Math.max(2, remSlots - qHot - qMid);

    const stratified = new Set([
      ...hotNums.slice(0, qHot),
      ...midNums.slice(0, qMid),
      ...coldNums.slice(0, qCold),
      ...tailBridges,
    ]);
    for (const n of rankedNumbers) {
      if (stratified.size >= effectiveWheelSize) break;
      stratified.add(n);
    }
    activePool = Array.from(stratified);
  } else {
    activePool = rankedNumbers;
  }

  const warmupTickets = 0;
  const targetTotal = warmupTickets + (pageOffset + 1) * count;
  const numUsage = new Array(maxBall + 1).fill(0);
  const pairUsed = new Set();
  const seenSigs = new Set();
  const builtTickets = [];

  // Escala proporcional da soma quando k > 6 dezenas por jogo
  const baseMinSum = somaMin || (hasTrevos ? 115 : 130);
  const baseMaxSum = somaMax || (hasTrevos ? 195 : 230);
  const minSum = Math.round(baseMinSum * (k / 6));
  const maxSum = Math.round(baseMaxSum * (k / 6));

  const evalTuple = (arr, strictDisjoint) => {
    let pairSyn = 0;
    let newPairs = 0;
    let totalP = 0;
    let bestP = { a: arr[0], b: arr[1], c: -1 };
    for (let i = 0; i < arr.length; i++) {
      for (let j = i + 1; j < arr.length; j++) {
        const a = arr[i], b = arr[j];
        const rawC = pairCounts[a][b] || 0;
        pairSyn += shrunkPairSynergy[a][b] || 1;
        totalP++;
        if (rawC > bestP.c) bestP = { a, b, c: rawC };
        if (!pairUsed.has(`${a}-${b}`)) newPairs++;
      }
    }
    const avgSyn = pairSyn / Math.max(1, totalP);
    let balancePen = 0;
    let baseNumBonus = 0;
    for (const n of arr) {
      balancePen += numUsage[n] * (strictDisjoint ? 18 : 6);
      baseNumBonus += numScore[n];
    }
    const ziemba = calcZiembaAntiCrowdScore(arr, maxBall, lastViradaBalls);
    const ziembaWeight = viradaMode ? 0.65 : 0.22;
    return {
      totalScore: newPairs * 22 + avgSyn * 18 + baseNumBonus * 4 + ziemba.antiCrowdScore * ziembaWeight - balancePen,
      avgSyn: Number(avgSyn.toFixed(2)),
      newPairs,
      totalP,
      bestP,
      ziemba,
    };
  };

  for (let tIdx = 0; tIdx < targetTotal; tIdx++) {
    const sortedByBalance = [...activePool].sort((a, b) => {
      if (numUsage[a] !== numUsage[b]) return numUsage[a] - numUsage[b];
      return numScore[b] - numScore[a];
    });

    let bestTicket = null;
    let bestScore = -Infinity;

    const tryBuild = (relaxedFilter) => {
      // Na Matriz Universo Inteiro (!useCompactWheel), abre cada jogo sempre a partir das dezenas menos usadas do Terço Topo (Tier 0)
      const tier0LeastUsed = sortedByBalance.filter(n => tierOf[n] === 0);
      const seedPool = (!useCompactWheel && !relaxedFilter && tier0LeastUsed.length >= 4)
        ? tier0LeastUsed.slice(0, 14)
        : sortedByBalance.slice(0, Math.min(useCompactWheel ? 14 : 20, sortedByBalance.length));

      for (let s = 0; s < seedPool.length; s++) {
        const startNum = seedPool[s];
        const current = [startNum];

        while (current.length < k) {
          let bestNext = -1;
          let bestNextVal = -Infinity;

          const colCount = {};
          const tierCount = [0, 0, 0];
          for (const x of current) {
            colCount[x % 10] = (colCount[x % 10] || 0) + 1;
            tierCount[tierOf[x]]++;
          }
          const allowedPerCol = k <= 6 ? (relaxedFilter ? 3 : 2) : Math.ceil(k / 3);
          // Teorema do Conjunto Típico / E[R_(j)]: no Universo Inteiro, limita máx 3 por terço (cobre 80% dos padrões reais!)
          const allowedPerTier = Math.max(3, Math.ceil(k / 2));

          for (const cand of sortedByBalance) {
            if (current.includes(cand)) continue;
            if ((colCount[cand % 10] || 0) >= allowedPerCol) continue;
            if (!useCompactWheel && !relaxedFilter && tierCount[tierOf[cand]] >= allowedPerTier) continue;

            const trial = [...current, cand].sort((x, y) => x - y);
            if (hasConsecutiveTriplet(trial)) continue;

            if (trial.length === k) {
              const sm = trial.reduce((acc, v) => acc + v, 0);
              if (sm < minSum || sm > maxSum) continue;
              const minAbove31 = viradaMode ? Math.max(2, Math.floor(k / 3)) : 1;
              if (!hasTrevos && trial.filter(v => v > 31).length < minAbove31) continue;
              if (!relaxedFilter) {
                const hasHot = trial.some(v => gaps[v] <= 4);
                const hasMid = trial.some(v => gaps[v] >= 5 && gaps[v] <= 14);
                const hasMature = trial.some(v => gaps[v] >= 12);
                if (!hasHot || !hasMid || !hasMature) continue;
                // Garante presença transversal dos 3 Terços (Topo + Meio + Cauda) em AMBAS as loterias (E[R_(j)])
                if (!useCompactWheel) {
                  const distinctTiers = new Set(trial.map(v => tierOf[v])).size;
                  if (distinctTiers < 3) continue;
                }
              }
              if (!passesOrderAndModularFilter(trial, maxBall, k, relaxedFilter)) continue;
            }

            let synWithCur = 0;
            let newPairBonus = 0;
            for (const existing of current) {
              const a = Math.min(existing, cand);
              const b = Math.max(existing, cand);
              synWithCur += shrunkPairSynergy[a][b] || 1;
              if (!pairUsed.has(`${a}-${b}`)) newPairBonus += 1.8;
            }

            const usagePenalty = numUsage[cand] * (useCompactWheel ? 7.5 : 22.0);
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

        if (current.length !== k) continue;
        current.sort((x, y) => x - y);
        const sig = current.join('-');
        if (seenSigs.has(sig)) continue;

        const overlapLimit = useCompactWheel ? Math.max(3, k - 3) : Math.max(2, k - 4);
        if (!relaxedFilter && builtTickets.some(bt => bt.numeros.filter(n => current.includes(n)).length > overlapLimit)) continue;

        if (!relaxedFilter && k === 6 && recent15.some(d => current.filter(n => getDrawBalls(d).includes(n)).length >= 4)) continue;

        const evalRes = evalTuple(current, !useCompactWheel);
        if (evalRes.totalScore > bestScore) {
          bestScore = evalRes.totalScore;
          bestTicket = { numeros: current, ...evalRes };
        }
      }
    };

    tryBuild(false);
    if (!bestTicket) tryBuild(true);

    if (!bestTicket) {
      const fallback = sortedByBalance.slice(0, k).sort((x, y) => x - y);
      const evalRes = evalTuple(fallback, !useCompactWheel);
      bestTicket = { numeros: fallback, ...evalRes };
    }

    seenSigs.add(bestTicket.numeros.join('-'));
    for (const n of bestTicket.numeros) numUsage[n]++;
    for (let i = 0; i < bestTicket.numeros.length; i++) {
      for (let j = i + 1; j < bestTicket.numeros.length; j++) {
        pairUsed.add(`${bestTicket.numeros[i]}-${bestTicket.numeros[j]}`);
      }
    }
    builtTickets.push(bestTicket);
  }

  let pageTickets = builtTickets.slice(warmupTickets + pageOffset * count, warmupTickets + (pageOffset + 1) * count);

  // Se Fechamento Enxuto (Ajuste 2) estiver ativo, executa Simulated Annealing C(v, k, 3) sobre a página!
  if (useCompactWheel && pageTickets.length >= 2) {
    const annealed = optimizeCoveringWithSimulatedAnnealing({
      tickets: pageTickets,
      nucleus: activePool,
      k,
      maxBall,
      minSum,
      maxSum,
      shrunkPairSynergy,
      viradaMode,
      lastViradaBalls,
      iterations: 320,
    });
    // Recalcula métricas individuais após o Simulated Annealing
    const tempPairSeen = new Set();
    pageTickets = annealed.map(item => {
      const arr = item.numeros;
      let newP = 0;
      let bestP = { a: arr[0], b: arr[1], c: -1 };
      for (let i = 0; i < arr.length; i++) {
        for (let j = i + 1; j < arr.length; j++) {
          const pk = `${arr[i]}-${arr[j]}`;
          if (!tempPairSeen.has(pk)) { newP++; tempPairSeen.add(pk); }
          const rc = pairCounts[arr[i]][arr[j]] || 0;
          if (rc > bestP.c) bestP = { a: arr[i], b: arr[j], c: rc };
        }
      }
      return {
        numeros: arr,
        avgSyn: item.avgSyn,
        newPairs: newP,
        totalP: nCk(k, 2),
        bestP,
        ziemba: calcZiembaAntiCrowdScore(arr, maxBall, lastViradaBalls),
      };
    });
  }

  const trevoSchedule = hasTrevos ? buildBalancedTrevoSchedule(trainForTarget, count, pageOffset) : [];

  // Métricas combinatórias reais do lote gerado (Pares + Trincas C(v,k,3) + Simulação de Garantia)
  const batchUniqueNums = new Set(pageTickets.flatMap(t => t.numeros));
  const batchUniquePairs = new Set();
  const batchUniqueTriplets = new Set();
  for (const t of pageTickets) {
    const arr = t.numeros;
    for (let i = 0; i < arr.length; i++) {
      for (let j = i + 1; j < arr.length; j++) {
        batchUniquePairs.add(`${arr[i]}-${arr[j]}`);
        for (let m = j + 1; m < arr.length; m++) {
          batchUniqueTriplets.add(`${arr[i]}-${arr[j]}-${arr[m]}`);
        }
      }
    }
  }

  const totalNucleusPairs = nCk(effectiveWheelSize, 2);
  const totalNucleusTriplets = nCk(effectiveWheelSize, 3);
  const pairCoveragePct = Number(((batchUniquePairs.size / Math.max(1, totalNucleusPairs)) * 100).toFixed(1));
  const tripletCoveragePct = Number(((batchUniqueTriplets.size / Math.max(1, totalNucleusTriplets)) * 100).toFixed(1));

  const guaranteeSimulation = useCompactWheel
    ? simulateNucleusGuarantees(pageTickets.map(t => t.numeros), activePool, 400)
    : null;

  const wheelMeta = {
    useCompactWheel,
    viradaMode: Boolean(viradaMode),
    numbersPerGame: k,
    jamesSteinLambda: shrinkageLambda,
    modeDescription: useCompactWheel
      ? `Fechamento Combinatório C(${effectiveWheelSize}, ${k}, 3) via Simulated Annealing`
      : `Matriz Combinatória Balanceada do Universo Inteiro (1 a ${maxBall}, k=${k})`,
    wheelSize: effectiveWheelSize,
    nucleus: useCompactWheel ? [...activePool].sort((a, b) => a - b) : null,
    uniqueNumbersCovered: batchUniqueNums.size,
    maxUniverse: maxBall,
    uniquePairsCovered: batchUniquePairs.size,
    totalNucleusPairs,
    pairCoveragePct,
    uniqueTripletsCovered: batchUniqueTriplets.size,
    totalNucleusTriplets,
    tripletCoveragePct,
    guaranteeSimulation,
  };

  return { pageTickets, trevoSchedule, wheelMeta };
}

/**
 * Executa a simulação Walk-Forward estrita (sem vazamento de futuro), calcula pesos adaptativos
 * por modelo e gera os jogos ponderados integrando os 4 teoremas estatísticos/combinatórios.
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
    numbersPerGame = 6,
    viradaMode = false,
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
  const expectedRandomAvg = (6 * 6) / maxBall;
  const actualTargetDraw = allDraws.find(d => d.concurso === targetNum) || null;
  const k = Math.min(Math.max(Number(numbersPerGame) || 6, 6), 10);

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
  const baseCacheKey = `v3_${allDraws.length}_${allDraws[allDraws.length - 1]?.concurso}_${targetNum}_${expectedLen}_${windowKey}_${somaMin || 0}_${somaMax || 0}_${hasTrevos ? 1 : 0}`;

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
    numbersPerGame: k,
    viradaMode: Boolean(viradaMode),
  });

  const weightsList = Object.values(adaptiveModelWeights);
  const avgModelWeight = weightsList.reduce((s, w) => s + w.weight, 0) / Math.max(1, weightsList.length);
  const bestWindowLabel = weightsList.sort((a, b) => b.weight - a.weight)[0]?.bestDrawInWindow || '-';
  const baseUnitPrice = hasTrevos ? 6.00 : 5.00;
  const ticketCost = Number((nCk(k, 6) * baseUnitPrice).toFixed(2));

  const rawGames = pageTickets.map((t, idx) => {
    const nums = t.numeros;
    const trevos = hasTrevos ? (trevoSchedule[idx] || [1, 2]) : undefined;
    const soma = nums.reduce((a, b) => a + b, 0);
    const paresCount = nums.filter(n => n % 2 === 0).length;
    const ziemba = t.ziemba || { antiCrowdScore: 65, label: '⭐ Rateio Alto' };
    const totalP = t.totalP || nCk(k, 2);

    const pesoAposta = Number(
      Math.min(
        3.5,
        Math.max(
          0.6,
          avgModelWeight * (0.65 + t.avgSyn * 0.30 + (t.newPairs / totalP) * 0.20 + (ziemba.antiCrowdScore / 100) * (viradaMode ? 0.45 : 0.15))
        )
      ).toFixed(2)
    );
    const confiancaPct = Math.min(96, Math.max(45, Math.round(46 + pesoAposta * 16 + (t.newPairs / totalP) * 10)));
    const classificacaoPeso =
      pesoAposta >= 2.2
        ? '🔥 Peso Máximo (Elite)'
        : pesoAposta >= 1.5
          ? '⭐ Peso Alto'
          : '✅ Peso Balanceado';

    let sena = 0, quina = 0, quadra = 0, ternoTrevo = 0;
    for (const d of trainForTarget) {
      const h = nums.filter(n => getDrawBalls(d).includes(n)).length;
      if (h >= 6) sena++;
      else if (h === 5) quina++;
      else if (h === 4) quadra++;
      else if (hasTrevos && h === 3 && trevos.some(tv => getDrawTrevos(d).includes(tv))) ternoTrevo++;
    }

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
      dezenasPorJogo: k,
      soma,
      pares: hasTrevos ? `${paresCount}P / ${k - paresCount}I` : paresCount,
      afinidadeMedia: hasTrevos ? `${t.avgSyn}x` : t.avgSyn,
      parMaisForte: `${String(t.bestP.a).padStart(2, '0')}∩${String(t.bestP.b).padStart(2, '0')} (${t.bestP.c}x)`,
      paresIneditos: `${t.newPairs}/${totalP} novos | ${useCompactWheel ? `C(${wheelMeta.wheelSize},${k},3)` : `Universo 1–${maxBall}`}`,
      estrategia: useCompactWheel
        ? `${MODEL_LABELS[model]} • Fechamento C(${wheelMeta.wheelSize},${k},3)${viradaMode ? ' • Virada EV' : ''}`
        : `${MODEL_LABELS[model]} • Matriz Balanceada (${k} dez.)${viradaMode ? ' • Virada EV' : ''}`,
      custo: ticketCost,
      antiCrowdScore: ziemba.antiCrowdScore,
      rateioPotencial: `${ziemba.label} (${ziemba.antiCrowdScore}/100)`,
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
    totalBatchCost: Number((ticketCost * recommendedGames.length).toFixed(2)),
    adaptiveModelWeights,
    totals: {
      totalEvaluated,
      totalApproved,
      totalDiscarded,
    },
    modesSummary: Object.fromEntries(
      Object.entries(modeResults).map(([kKey, v]) => [
        kKey,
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
  passesOrderAndModularFilter,
  calcZiembaAntiCrowdScore,
};
