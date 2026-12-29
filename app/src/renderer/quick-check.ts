// The prompt carries the seed so checks still work after a restart. Answers stay local.
export function quickCheck(seed = Math.floor(Math.random() * 900000) + 100000) {
  const digits = String(seed).split('').map(Number);
  const [a, b, c, d, e, f] = digits;
  const n = 31 + b;
  const k = 3 + c % 4;
  const m = 7 + d % 3;
  const word = 'ABA' + digits.map((x) => x % 2 ? 'BA' : 'AB').join('') + 'ABA';
  const weights = digits.map((x, i) => x + i * 3 + 1);
  const limit = 38 + e;
  const prompt = [
    'Quick check #' + seed,
    'Without tools, answer these five questions. Put the five integers on one line as CHECK [a,b,c,d,e].',
    '1. Start at ' + (a + 1) + '. Repeat six times: multiply by ' + k + ', add ' + (b + 3) + ', then take the remainder modulo 41. What is the final value?',
    '2. How many integers from 1 through ' + n + ' are divisible by exactly one of ' + k + ' and ' + m + '?',
    '3. Count all occurrences of ABA in ' + word + ', including overlaps.',
    '4. Choose exactly three distinct positions in [' + weights.join(', ') + ']. What is the largest possible sum at most ' + limit + '?',
    '5. How many ordered triples of different digits from 0 through 9 sum to ' + (10 + f) + '? Zero may come first.',
  ].join('\n');
  let x = a + 1;
  for (let i = 0; i < 6; i++) x = (x * k + b + 3) % 41;
  let count = 0;
  for (let i = 1; i <= n; i++) if ((i % k === 0) !== (i % m === 0)) count++;
  let best = 0;
  let triples = 0;
  for (let i = 0; i < 10; i++) {
    for (let j = i + 1; j < 10; j++) {
      for (let l = j + 1; l < 10; l++) {
        if (i + j + l === 10 + f) triples += 6;
        if (l >= weights.length) continue;
        const sum = weights[i] + weights[j] + weights[l];
        if (sum <= limit) best = Math.max(best, sum);
      }
    }
  }
  return { prompt, answers: [x, count, word.match(/(?=ABA)/g)!.length, best, triples] };
}

export function gradeCheck(prompt: string, reply: string) {
  const seed = /^Quick check #([1-9]\d{5})\n/.exec(prompt);
  if (!seed) return;
  const check = quickCheck(Number(seed[1]));
  if (prompt !== check.prompt) return;
  const lines = reply.split('\n').map((s) => s.trim()).filter((s) => /^CHECK\b/.test(s));
  if (lines.length !== 1 || !/^CHECK\s*\[\s*-?\d+(?:\s*,\s*-?\d+){4}\s*\]$/.test(lines[0])) return;
  const values = lines[0].match(/-?\d+/g)!.map(Number);
  return { score: check.answers.filter((v, i) => v === values[i]).length, answers: check.answers };
}
