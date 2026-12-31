(() => {
  'use strict';

  const VOWEL_SET = new Set(['a', 'e', 'i', 'o', 'u']);

  function cleanRaw(str) {
    return String(str || '')
      .toLowerCase()
      .replace(/[’'`‘״׳"]/g, '')
      .replace(/[־–—-]/g, ' ')
      .replace(/[.,…!?:;]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  /**
   * Extracts all acceptable transliteration targets from a word's transliteration field.
   * Examples:
   *   "mitpate (lehitpatot)" -> ["mitpate", "lehitpatot", "mitpate lehitpatot"]
   *   "nose / nos'im"        -> ["nose", "nos'im"]
   *   "leha'anik (ma'anik / he'enik)" -> ["leha'anik", "ma'anik", "he'enik"]
   */
  function extractTargetForms(translitStr) {
    const raw = String(translitStr || '').trim();
    if (!raw) return [];

    const forms = [];
    const add = s => {
      const cleaned = String(s || '').trim().replace(/\s+/g, ' ');
      if (cleaned && !forms.includes(cleaned)) forms.push(cleaned);
    };

    // Strip parenthetical groups to get primary form
    const withoutParens = raw.replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim();
    withoutParens.split('/').forEach(part => add(part));

    // Also accept each form inside parentheses (e.g. infinitive or fem/plural)
    const parenMatches = raw.match(/\(([^)]+)\)/g) || [];
    for (const pm of parenMatches) {
      const inner = pm.slice(1, -1);
      inner.split('/').forEach(part => add(part));
    }

    // Also accept full flattened string without parens/slashes if user typed both
    const fullFlat = raw.replace(/[()]/g, ' ').replace(/\s*\/\s*/g, ' ').replace(/\s+/g, ' ').trim();
    if (fullFlat) add(fullFlat);

    return forms;
  }

  /**
   * Normalizes phonetic spelling while keeping VOWELS (a, e, i, o, u) strictly distinct!
   * When relaxed=true, also allows:
   *   - h <-> ch/kh (e.g. "muhlat" for "muchlat")
   *   - ei <-> e (tzere with or without yod, e.g. "baale" for "ba'alei")
   *   - s <-> tz? NO — keep s and tz distinct so real consonant mistakes are caught.
   */
  function canonicalizePhonetic(str, { relaxed = false } = {}) {
    let s = cleanRaw(str);
    if (!s) return '';

    // Remove spaces so "be-ikvot", "be ikvot", "beikvot" all compare cleanly
    s = s.replace(/\s+/g, '');

    // Normalize common vowel-spelling conventions that represent the SAME vowel sound
    // (never conflate different vowels like i vs u, a vs e, o vs u!)
    s = s
      .replace(/ee/g, 'i')
      .replace(/oo/g, 'u')
      .replace(/iy/g, 'i')
      .replace(/yi/g, 'i')
      .replace(/ey/g, 'ei')
      .replace(/ay/g, 'ai')
      .replace(/oy/g, 'oi')
      .replace(/uy/g, 'ui');

    // Consonant digraphs (before single-letter rules)
    s = s
      .replace(/kh/g, 'X')
      .replace(/ch/g, 'X')
      .replace(/tz/g, 'C')
      .replace(/ts/g, 'C')
      .replace(/sh/g, 'S')
      .replace(/ph/g, 'f')
      .replace(/ck/g, 'k')
      .replace(/qu/g, 'kv');

    // Trailing silent 'h' after a vowel (e.g. anavah -> anava, mitpateh -> mitpate)
    // Does not affect ch/kh/sh since those were already mapped to X/S above.
    s = s.replace(/([aeiou])h$/g, '$1');

    // Single consonant equivalences
    s = s
      .replace(/[qc]/g, 'k')
      .replace(/w/g, 'v');

    // Collapse doubled consonants (Hebrew dagesh doesn't double modern Israeli pronunciation)
    s = s.replace(/([^aeiou])\1+/g, '$1');

    if (relaxed) {
      // Allow plain 'h' for chet/khaf ('X') and 'ei' <-> 'e' (tzere)
      s = s
        .replace(/X/g, 'h')
        .replace(/ei/g, 'e');
    }

    return s;
  }

  /**
   * Extracts the vowel skeleton (e.g. "muchlat" -> "ua", "michlat" -> "ia").
   * Collapses diphthongs ei->e, ai->ai, oi->oi cleanly for human-readable vowel diagnostics.
   */
  function extractVowelSkeleton(str) {
    const canon = canonicalizePhonetic(str, { relaxed: true });
    const vowels = [];
    for (const ch of canon) {
      if (VOWEL_SET.has(ch)) vowels.push(ch);
    }
    return vowels;
  }

  function levenshteinOps(a, b) {
    const m = a.length;
    const n = b.length;
    const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
    for (let i = 0; i <= m; i++) dp[i][0] = i;
    for (let j = 0; j <= n; j++) dp[0][j] = j;

    for (let i = 1; i <= m; i++) {
      for (let j = 1; j <= n; j++) {
        const cost = a[i - 1] === b[j - 1] ? 0 : 1;
        dp[i][j] = Math.min(
          dp[i - 1][j] + 1,
          dp[i][j - 1] + 1,
          dp[i - 1][j - 1] + cost
        );
      }
    }

    const ops = [];
    let i = m;
    let j = n;
    while (i > 0 || j > 0) {
      if (i > 0 && j > 0 && a[i - 1] === b[j - 1]) {
        ops.push({ status: 'ok', char: a[i - 1] });
        i -= 1;
        j -= 1;
      } else if (i > 0 && j > 0 && dp[i][j] === dp[i - 1][j - 1] + 1) {
        ops.push({ status: 'wrong', char: a[i - 1], expected: b[j - 1] });
        i -= 1;
        j -= 1;
      } else if (j > 0 && (i === 0 || dp[i][j] === dp[i][j - 1] + 1)) {
        ops.push({ status: 'missing', char: b[j - 1] });
        j -= 1;
      } else {
        ops.push({ status: 'extra', char: a[i - 1] });
        i -= 1;
      }
    }
    return { distance: dp[m][n], ops: ops.reverse() };
  }

  /**
   * Checks a user's typed phonetic pronunciation against word.transliteration.
   * Returns:
   *  {
   *    verdict: 'exact' | 'phonetic' | 'vowel_mismatch' | 'wrong',
   *    isCorrect: boolean,
   *    preferredTarget: string,
   *    matchedTarget: string,
   *    userCleaned: string,
   *    userVowels: string[],
   *    targetVowels: string[],
   *    diff: Array<{ status, char, expected? }>,
   *    feedback: string
   *  }
   */
  function checkPronunciationAnswer(userInput, word) {
    const targets = extractTargetForms(word?.transliteration || '');
    const preferredTarget = targets[0] || '';
    const userCleaned = cleanRaw(userInput);
    const userStrict = canonicalizePhonetic(userInput, { relaxed: false });
    const userRelaxed = canonicalizePhonetic(userInput, { relaxed: true });

    if (!userStrict || !targets.length) {
      return {
        verdict: 'wrong',
        isCorrect: false,
        preferredTarget,
        matchedTarget: preferredTarget,
        userCleaned,
        userVowels: [],
        targetVowels: extractVowelSkeleton(preferredTarget),
        diff: [],
        feedback: 'Check the pronunciation below.',
      };
    }

    // 1. Strict phonetic match (exact vowels + standard digraphs ch/kh, tz/ts, k/c/q, etc.)
    for (const t of targets) {
      if (canonicalizePhonetic(t, { relaxed: false }) === userStrict) {
        return {
          verdict: 'exact',
          isCorrect: true,
          preferredTarget,
          matchedTarget: t,
          userCleaned,
          userVowels: extractVowelSkeleton(userInput),
          targetVowels: extractVowelSkeleton(t),
          diff: [],
          feedback: 'Spot-on pronunciation!',
        };
      }
    }

    // 2. Relaxed match (same exact vowels, forgiving h <-> ch/kh or e <-> ei)
    for (const t of targets) {
      if (canonicalizePhonetic(t, { relaxed: true }) === userRelaxed) {
        return {
          verdict: 'phonetic',
          isCorrect: true,
          preferredTarget,
          matchedTarget: t,
          userCleaned,
          userVowels: extractVowelSkeleton(userInput),
          targetVowels: extractVowelSkeleton(t),
          diff: [],
          feedback: `Right pronunciation! (Standard spelling: ${t})`,
        };
      }
    }

    // 3. Find closest target for crisp diff & vowel-mismatch diagnostics
    let bestTarget = preferredTarget;
    let bestDist = Infinity;
    let bestDiff = [];
    const userDisplay = userCleaned.replace(/\s+/g, ' ');

    for (const t of targets) {
      const targetDisplay = cleanRaw(t).replace(/\s+/g, ' ');
      const { distance, ops } = levenshteinOps(userDisplay, targetDisplay);
      if (distance < bestDist) {
        bestDist = distance;
        bestTarget = t;
        bestDiff = ops;
      }
    }

    const userVowels = extractVowelSkeleton(userInput);
    const targetVowels = extractVowelSkeleton(bestTarget);
    const vowelsMatch = userVowels.join('') === targetVowels.join('');

    if (!vowelsMatch && userVowels.length && targetVowels.length) {
      const uStr = userVowels.join('–');
      const tStr = targetVowels.join('–');
      return {
        verdict: 'vowel_mismatch',
        isCorrect: false,
        preferredTarget,
        matchedTarget: bestTarget,
        userCleaned,
        userVowels,
        targetVowels,
        diff: bestDiff,
        feedback: `Vowel mismatch — you typed (${uStr}), expected (${tStr})`,
      };
    }

    return {
      verdict: 'wrong',
      isCorrect: false,
      preferredTarget,
      matchedTarget: bestTarget,
      userCleaned,
      userVowels,
      targetVowels,
      diff: bestDiff,
      feedback: 'Not quite — compare the pronunciation & niqqud below.',
    };
  }

  /**
   * Builds a progressive letter hint for the primary transliteration (e.g. "m u _ _ _ _ _").
   */
  function buildPronounceHint(word, revealCount = 1) {
    const targets = extractTargetForms(word?.transliteration || '');
    const target = targets[0] || '';
    const chars = [...target];
    let revealed = 0;
    let total = 0;
    const out = chars.map(ch => {
      if (!/[a-zA-Z]/.test(ch)) return ch;
      total += 1;
      if (revealed < revealCount) {
        revealed += 1;
        return ch;
      }
      return '_';
    });
    return {
      display: out.join(' '),
      revealed,
      total,
      target,
    };
  }

  /**
   * Builds a vowel-pattern mask hint (e.g. "_ u _ _ _ a _" or "vowels: u – a").
   */
  function buildVowelHint(word) {
    const targets = extractTargetForms(word?.transliteration || '');
    const vowels = extractVowelSkeleton(targets[0] || '');
    return vowels.length ? vowels.join(' · ') : '';
  }

  /**
   * Extracts a clean Hebrew string suitable for he-IL speech synthesis
   * (takes primary form before '/' or '(' when primaryOnly=true).
   */
  function cleanHebrewForSpeech(hebrewStr, { primaryOnly = true } = {}) {
    let s = String(hebrewStr || '').trim();
    if (!s) return '';
    if (primaryOnly) {
      s = s.replace(/\([^)]*\)/g, ' ').split('/')[0];
    }
    return s.replace(/[־]/g, ' ').replace(/\s+/g, ' ').trim();
  }

  function isSpeechSupported() {
    return typeof window !== 'undefined' &&
      'speechSynthesis' in window &&
      typeof window.SpeechSynthesisUtterance === 'function';
  }

  function pickHebrewVoice() {
    if (!isSpeechSupported()) return null;
    try {
      const voices = window.speechSynthesis.getVoices() || [];
      return (
        voices.find(v => /^he(-|_)?IL$/i.test(v.lang)) ||
        voices.find(v => /^he\b/i.test(v.lang)) ||
        null
      );
    } catch {
      return null;
    }
  }

  function speakHebrew(hebrewStr, { primaryOnly = true, rate = 0.9, onStart, onEnd } = {}) {
    if (!isSpeechSupported()) return false;
    const text = cleanHebrewForSpeech(hebrewStr, { primaryOnly });
    if (!text) return false;
    try {
      window.speechSynthesis.cancel();
      const utter = new window.SpeechSynthesisUtterance(text);
      utter.lang = 'he-IL';
      utter.rate = rate;
      const voice = pickHebrewVoice();
      if (voice) utter.voice = voice;
      if (typeof onStart === 'function') utter.onstart = onStart;
      if (typeof onEnd === 'function') {
        utter.onend = onEnd;
        utter.onerror = onEnd;
      }
      window.speechSynthesis.speak(utter);
      return true;
    } catch {
      return false;
    }
  }

  window.PronounceMatch = {
    extractTargetForms,
    canonicalizePhonetic,
    extractVowelSkeleton,
    checkPronunciationAnswer,
    buildPronounceHint,
    buildVowelHint,
    cleanHebrewForSpeech,
    isSpeechSupported,
    speakHebrew,
  };
})();
