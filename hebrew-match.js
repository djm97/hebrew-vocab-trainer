(() => {
  'use strict';

  const NIQQUD_RE = /[\u0591-\u05C7]/g;
  const CHOLAM_CHASER = '\u05B9';
  const CHOLAM_HASER_VAV = '\u05BA';
  const KUBBUTZ = '\u05BB';
  const CHIRIK = '\u05B4';
  const DAGESH = '\u05BC';
  const SHVA = '\u05B0';
  const METEG = '\u05BD';

  const FINAL_TO_BASE = { 'ך': 'כ', 'ם': 'מ', 'ן': 'נ', 'ף': 'פ', 'ץ': 'צ' };

  function stripNiqqud(str) {
    return String(str || '').replace(NIQQUD_RE, '');
  }

  function normalizeText(str) {
    return stripNiqqud(str)
      .replace(/[־–—-]/g, ' ')
      .replace(/[׳״'"`.,…!?():]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function normalizeNoFinal(str) {
    return normalizeText(str)
      .split('')
      .map(ch => FINAL_TO_BASE[ch] || ch)
      .join('');
  }

  /**
   * Parses a Hebrew string with niqqud into letter clusters: [{ base, marks }]
   */
  function parseHebrewClusters(str) {
    const clusters = [];
    for (const ch of String(str || '')) {
      if (/[\u0591-\u05C7]/.test(ch)) {
        if (clusters.length) clusters[clusters.length - 1].marks += ch;
      } else {
        clusters.push({ base: ch, marks: '' });
      }
    }
    return clusters;
  }

  function isHebrewLetter(ch) {
    return ch >= '\u05D0' && ch <= '\u05EA';
  }

  /**
   * Converts a pointed Hebrew string into standard modern unpointed Israeli spelling (ktiv male),
   * while also being able to emit acceptable spelling variants (e.g., with/without mater lectionis י/ו).
   */
  function toKtivMale(pointedStr) {
    const clusters = parseHebrewClusters(pointedStr);
    let out = '';

    for (let i = 0; i < clusters.length; i++) {
      const cur = clusters[i];
      const prev = i > 0 ? clusters[i - 1] : null;
      const next = i + 1 < clusters.length ? clusters[i + 1] : null;
      const marks = cur.marks;

      // Double consonant vav in middle of word (e.g. יִוָּצֵר -> יווצר, כַּוָּנָה -> כוונה)
      // Must have a vowel mark (patach/kamatz/tzere/segol/chirik) — never double shuruk (וּ)!
      const isConsonantalVav =
        cur.base === 'ו' &&
        !marks.includes(CHOLAM_CHASER) &&
        !marks.includes(CHOLAM_HASER_VAV) &&
        /[\u05B7\u05B8\u05B5\u05B6\u05B4]/.test(marks) &&
        prev && isHebrewLetter(prev.base) &&
        next && isHebrewLetter(next.base) &&
        prev.base !== 'ו' && next.base !== 'ו';

      out += cur.base;
      if (isConsonantalVav) {
        out += 'ו';
      }

      if (!isHebrewLetter(cur.base)) continue;

      const nextIsVav = next && next.base === 'ו';
      const nextIsYod = next && next.base === 'י';

      // Kubbutz (u) -> insert ו unless already followed by ו
      if (marks.includes(KUBBUTZ) && !nextIsVav) {
        out += 'ו';
        continue;
      }

      // Cholam chaser (o) -> insert ו unless this letter is ו, next is ו, or next is silent א (e.g. רֹאשׁ, לֹא)
      const nextIsSilentAlef = next && next.base === 'א' && !next.marks;
      if ((marks.includes(CHOLAM_CHASER) || marks.includes(CHOLAM_HASER_VAV)) && cur.base !== 'ו' && !nextIsVav && !nextIsSilentAlef) {
        out += 'ו';
        continue;
      }

      // Chirik (i) in open syllable or before dagesh-chazak (e.g. סִכּוּם -> סיכום, פִּיצֶ׳ר, שִׁלּוּב -> שילוב)
      // Avoid inserting י when next letter has shva nach (closed syllable like מִסְמָךְ, מִתְלַבְּטִים, לִתְפֹּר)
      // or right after prefix מ/ל/ב/כ/ש/ה/נ/י/ת before shva.
      if (marks.includes(CHIRIK) && !nextIsYod && next && isHebrewLetter(next.base)) {
        const nextHasShva = next.marks.includes(SHVA);
        const nextHasDagesh = next.marks.includes(DAGESH);
        const isFinalNext = !clusters[i + 2] || !isHebrewLetter(clusters[i + 2].base);
        const isWordStartPrefix = i === 0 && 'מלנבתיה'.includes(cur.base);
        if (!nextHasShva && !isFinalNext) {
          // Insert י in Pi'el/Pi'ul/nouns like סִכּוּם, שִׁנּוּי, קִדּוּם, or when next has dagesh chazak (not prefix+dagesh)
          if (nextHasDagesh && !isWordStartPrefix) {
            out += 'י';
          } else if (!isWordStartPrefix && !next.marks.includes(METEG) && cur.base !== 'י') {
            // Open syllable chirik inside stem (e.g. תָּכְנִית already has י, גִּישָׁה already has י)
            // Keep conservative here for display form; variant generator handles optional י!
          }
        }
      }
    }

    return normalizeText(out);
  }

  /**
   * Builds all acceptable normalized Hebrew spellings for a vocabulary item.
   * Handles:
   * - Slash alternatives: "נוֹשֵׂא / נוֹשְׂאִים", "אֲנִי אָנִיף אוֹתָךְ / אוֹתְךָ"
   * - Parenthesized alternatives: "לְהַעֲנִיק (מַעֲנִיק / הֶעֱנִיק)", "לוּחַ זְמַנִּים (לוּ״ז)"
   * - Trailing preposition ellipsis: "לְהָסִיר מ־..." -> "להסיר" and "להסיר מ"
   * - Explicit "Ktiv male: ..." annotations in word.note
   * - Automatic pointed -> unpointed (ktiv chaser) AND pointed -> ktiv male conversions
   */
  function extractRawForms(word) {
    const raw = String(word?.hebrew || '').trim();
    const forms = [];

    const addSlashParts = (segment) => {
      const trimmed = segment.trim();
      if (!trimmed) return;
      if (!trimmed.includes('/')) {
        forms.push(trimmed);
        return;
      }
      const parts = trimmed.split('/').map(p => p.trim()).filter(Boolean);
      if (parts.length >= 2) {
        // Check if first part has multiple words and later parts are single-word endings
        // e.g. "אֲנִי אָנִיף אוֹתָךְ / אוֹתְךָ"
        const firstTokens = parts[0].split(/\s+/);
        if (firstTokens.length > 1 && parts.slice(1).every(p => p.split(/\s+/).length === 1)) {
          const prefix = firstTokens.slice(0, -1).join(' ');
          forms.push(parts[0]);
          for (const alt of parts.slice(1)) {
            forms.push(`${prefix} ${alt}`);
          }
        } else {
          for (const p of parts) forms.push(p);
        }
      }
    };

    // Split outer text and parenthesized text
    const parenMatches = [];
    const withoutParens = raw.replace(/\(([^)]+)\)/g, (_, inner) => {
      parenMatches.push(inner);
      return '';
    }).trim();

    addSlashParts(withoutParens);
    for (const inner of parenMatches) {
      addSlashParts(inner);
    }

    // Handle trailing ellipsis / preposition like "לְהָסִיר מ־..." -> also accept base "לְהָסִיר"
    for (const f of [...forms]) {
      if (/[…\.]{2,}|־\s*$/.test(f)) {
        const cleaned = f.replace(/[…\.]+/g, '').trim();
        forms.push(cleaned);
        const withoutTrailingPrep = cleaned.replace(/\s+[מבלכשה]־?$/, '').trim();
        if (withoutTrailingPrep && withoutTrailingPrep !== cleaned) {
          forms.push(withoutTrailingPrep);
        }
      }
    }

    // Extract explicit Ktiv male forms from word.note (e.g. "Ktiv male: מוּגְדָּר." or "Ktiv male: מְדוֹרָג / מוּדְרָג.")
    const note = String(word?.note || '');
    const ktivMatch = note.match(/Ktiv male:\s*([^.;\n]+)/i);
    if (ktivMatch) {
      addSlashParts(ktivMatch[1]);
    }

    // Extract "Standalone noun: חֲשִׂיפָה" style notes if present
    const standaloneMatch = note.match(/Standalone\s+\w+:\s*([\u0590-\u05FF\s/]+)/i);
    if (standaloneMatch) {
      addSlashParts(standaloneMatch[1]);
    }

    return forms;
  }

  /**
   * Computes a "mater-lectionis-stripped" consonantal skeleton (removes internal ו and י)
   * so valid ktiv male/chaser differences like סיכום/סכום or תוכנית/תכנית can be detected
   * without falsely accepting genuinely different consonant roots.
   */
  function consonantalSkeleton(normalized) {
    return normalized
      .split(' ')
      .map(tok => {
        if (tok.length <= 2) return tok;
        // Keep first and last letter; strip internal mater lectionis ו / י
        const first = tok[0];
        const last = tok[tok.length - 1];
        const mid = tok.slice(1, -1).replace(/[וי]/g, '');
        return first + mid + last;
      })
      .join(' ');
  }

  function getAcceptedAnswers(word) {
    const rawForms = extractRawForms(word);
    const exactSet = new Set();
    const ktivForms = [];

    for (const f of rawForms) {
      const plain = normalizeText(f);
      const ktiv = toKtivMale(f);
      if (plain) exactSet.add(plain);
      if (ktiv) {
        exactSet.add(ktiv);
        ktivForms.push(ktiv);
      }
    }

    // Build preferred write target (for progressive letter hints & diff display):
    // Prefer explicit Ktiv male from note if present, else first ktiv-male form!
    const note = String(word?.note || '');
    const ktivMatch = note.match(/Ktiv male:\s*([^.;\n/]+)/i);
    let preferred = '';
    if (ktivMatch) {
      preferred = normalizeText(ktivMatch[1]);
    }
    if (!preferred && ktivForms.length) {
      preferred = ktivForms[0];
    }
    if (!preferred) {
      preferred = normalizeText(word?.hebrew || '');
    }

    // Remove trailing single-letter preposition on preferred hint for phrases like "לְהָסִיר מ־..."
    if (/[…\.]{2,}/.test(String(word?.hebrew || '')) && /\s+[מבלכשה]$/.test(preferred)) {
      preferred = preferred.replace(/\s+[מבלכשה]$/, '').trim();
    }

    return {
      preferred,
      exact: [...exactSet],
      rawForms,
    };
  }

  /**
   * Standard Levenshtein edit distance for close-match selection & diffing
   */
  function levenshtein(a, b) {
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
    return dp[m][n];
  }

  /**
   * Computes character-by-character alignment between user input and target for visual diff feedback.
   * Returns array of { char, status: 'ok' | 'wrong' | 'missing' | 'extra' }
   */
  function computeLetterDiff(userStr, targetStr) {
    const a = [...userStr];
    const b = [...targetStr];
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
        ops.push({ char: b[j - 1], status: 'ok' });
        i--;
        j--;
      } else if (i > 0 && j > 0 && dp[i][j] === dp[i - 1][j - 1] + 1) {
        ops.push({ char: a[i - 1], expected: b[j - 1], status: 'wrong' });
        i--;
        j--;
      } else if (j > 0 && dp[i][j] === dp[i][j - 1] + 1) {
        ops.push({ char: b[j - 1], status: 'missing' });
        j--;
      } else {
        ops.push({ char: a[i - 1], status: 'extra' });
        i--;
      }
    }
    return ops.reverse();
  }

  /**
   * Evaluates a user's typed Hebrew answer against a vocab word.
   * Returns:
   * {
   *   verdict: 'exact' | 'ktiv' | 'sofit' | 'close' | 'wrong',
   *   isCorrect: boolean,
   *   matchedTarget: string,
   *   preferredTarget: string,
   *   userNormalized: string,
   *   diff: Array<{ char, expected?, status }>,
   *   feedback: string
   * }
   */
  function checkHebrewAnswer(userInput, word) {
    const userNorm = normalizeText(userInput);
    const { preferred, exact } = getAcceptedAnswers(word);

    if (!userNorm) {
      return {
        verdict: 'wrong',
        isCorrect: false,
        matchedTarget: preferred,
        preferredTarget: preferred,
        userNormalized: '',
        diff: computeLetterDiff('', preferred),
        feedback: 'Type the Hebrew word to check your answer.',
      };
    }

    // 1. Exact match against any accepted pointed/unpointed/ktiv-male form
    if (exact.includes(userNorm)) {
      return {
        verdict: 'exact',
        isCorrect: true,
        matchedTarget: userNorm,
        preferredTarget: preferred,
        userNormalized: userNorm,
        diff: computeLetterDiff(userNorm, userNorm),
        feedback: 'Exact match!',
      };
    }

    // 2. Final letter (sofit) mismatch only (e.g., מ instead of ם at end)
    const userNoFinal = normalizeNoFinal(userNorm);
    const sofitMatch = exact.find(t => normalizeNoFinal(t) === userNoFinal);
    if (sofitMatch) {
      return {
        verdict: 'sofit',
        isCorrect: true,
        matchedTarget: sofitMatch,
        preferredTarget: preferred,
        userNormalized: userNorm,
        diff: computeLetterDiff(userNorm, sofitMatch),
        feedback: `Correct! Watch the final letter (סופית): ${sofitMatch}`,
      };
    }

    // 3. Ktiv male / chaser mater-lectionis tolerance (optional internal ו / י)
    // Only accept if ALL non-mater consonants match identically AND edit distance <= 2
    // AND every difference is solely inserting/removing an internal ו or י!
    const userSkel = consonantalSkeleton(userNorm);
    const ktivCandidate = exact.find(t => {
      if (consonantalSkeleton(t) !== userSkel) return false;
      const dist = levenshtein(userNorm, t);
      if (dist > 2) return false;
      const ops = computeLetterDiff(userNorm, t);
      return ops.every(op => op.status === 'ok' || ((op.status === 'missing' || op.status === 'extra') && (op.char === 'ו' || op.char === 'י')));
    });
    if (ktivCandidate) {
      return {
        verdict: 'ktiv',
        isCorrect: true,
        matchedTarget: ktivCandidate,
        preferredTarget: preferred,
        userNormalized: userNorm,
        diff: computeLetterDiff(userNorm, preferred),
        feedback: `Correct! (Standard spelling: ${preferred})`,
      };
    }

    // 4. Find closest target for helpful diff display
    let bestTarget = preferred;
    let bestDist = Infinity;
    for (const t of exact) {
      const d = levenshtein(userNorm, t);
      if (d < bestDist) {
        bestDist = d;
        bestTarget = t;
      }
    }

    const isClose = bestDist === 1 && bestTarget.length >= 4;
    return {
      verdict: isClose ? 'close' : 'wrong',
      isCorrect: false,
      matchedTarget: bestTarget,
      preferredTarget: preferred,
      userNormalized: userNorm,
      diff: computeLetterDiff(userNorm, bestTarget),
      feedback: isClose
        ? 'Very close — just 1 letter off!'
        : 'Not quite — check the letters below and try again shortly.',
    };
  }

  /**
   * Produces progressive letter hint for Write Hebrew mode:
   * revealedCount = 1 reveals first letter + underscores/dots for remaining letters (preserving spaces).
   */
  function buildLetterHint(word, revealedCount) {
    const { preferred } = getAcceptedAnswers(word);
    const chars = [...preferred];
    let lettersShown = 0;
    let totalLetters = 0;
    for (const ch of chars) {
      if (ch !== ' ') totalLetters++;
    }

    const display = chars.map(ch => {
      if (ch === ' ') return '  ';
      if (lettersShown < revealedCount) {
        lettersShown++;
        return ch;
      }
      return '•';
    }).join(' ');

    return {
      display,
      revealed: Math.min(revealedCount, totalLetters),
      total: totalLetters,
      prefix: chars.slice(0, Math.min(revealedCount, chars.length)).join(''),
    };
  }

  const api = {
    stripNiqqud,
    normalizeText,
    toKtivMale,
    getAcceptedAnswers,
    checkHebrewAnswer,
    computeLetterDiff,
    buildLetterHint,
  };

  if (typeof window !== 'undefined') {
    window.HebrewMatch = api;
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})();
