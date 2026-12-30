(() => {
  'use strict';

  const AI_CONFIG_KEY = 'shalosh_bayom_ai_v1';
  const AVAILABLE_MODELS = [
    { id: 'gemini-helium', label: 'Gemini Helium (Recommended — Free tier)' },
    { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash (Free tier)' },
    { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite (Fastest — Free tier)' },
  ];

  const DEFAULT_AI_CONFIG = {
    apiKey: '',
    model: 'gemini-helium',
  };

  function loadAiConfig(storage = (typeof localStorage !== 'undefined' ? localStorage : null)) {
    if (!storage) return { ...DEFAULT_AI_CONFIG };
    try {
      const raw = storage.getItem(AI_CONFIG_KEY);
      if (!raw) return { ...DEFAULT_AI_CONFIG };
      const parsed = JSON.parse(raw);
      return { ...DEFAULT_AI_CONFIG, ...parsed };
    } catch {
      return { ...DEFAULT_AI_CONFIG };
    }
  }

  function saveAiConfig(cfg, storage = (typeof localStorage !== 'undefined' ? localStorage : null)) {
    if (!storage) return;
    try {
      storage.setItem(AI_CONFIG_KEY, JSON.stringify({
        apiKey: String(cfg?.apiKey || '').trim(),
        model: String(cfg?.model || DEFAULT_AI_CONFIG.model).trim() || DEFAULT_AI_CONFIG.model,
      }));
    } catch {
      // ignore storage errors
    }
  }

  function isAiConfigured(cfg) {
    return !!(cfg && cfg.apiKey && cfg.apiKey.trim().length > 10);
  }

  /**
   * Parses single or multi-line heard-word input into structured items.
   * Supports formats like:
   *   "sochel"
   *   "sochel - snake"
   *   "sochel (snake)"
   *   "mitlamtim\nlehaftiach\nmagbir"
   */
  function parseHeardInput(rawText, sharedContext = '', defaultCategory = 'auto', defaultSource = '', defaultKind = 'hebrew') {
    const lines = String(rawText || '')
      .split(/[\n,;]+/)
      .map(s => s.trim())
      .filter(Boolean);

    const out = [];
    const ctxFallback = String(sharedContext || '').trim();
    const srcFallback = String(defaultSource || '').trim();
    const kind = defaultKind === 'english' ? 'english' : 'hebrew';

    for (const line of lines) {
      let wordPart = line;
      let itemCtx = ctxFallback;

      // Check "word — context" or "word - context" or "word: context"
      const sepMatch = line.match(/^(.+?)\s*(?:—|–|\s-\s|:)\s*(.+)$/);
      if (sepMatch) {
        wordPart = sepMatch[1].trim();
        itemCtx = sepMatch[2].trim();
      } else {
        // Check "word (context)"
        const parenMatch = line.match(/^([^(]+?)\s*\(([^)]+)\)\s*$/);
        if (parenMatch && !/[\u0590-\u05FF]/.test(parenMatch[2])) {
          wordPart = parenMatch[1].trim();
          itemCtx = parenMatch[2].trim();
        }
      }

      if (wordPart) {
        out.push({
          raw: wordPart,
          context: itemCtx,
          category: defaultCategory || 'auto',
          source: srcFallback,
          kind,
        });
      }
    }
    return out;
  }

  /**
   * Formats inbox items as clean plain text for one-tap Copy List fallback.
   */
  function formatInboxForCopy(inboxItems) {
    return (inboxItems || [])
      .map(it => {
        const parts = [it.raw];
        if (it.context) parts.push(`(${it.context})`);
        const tags = [];
        if (it.kind === 'english') tags.push('EN → HE');
        if (it.category && it.category !== 'auto') tags.push(it.category);
        if (it.source) tags.push(it.source);
        if (tags.length) parts.push(`[${tags.join(' · ')}]`);
        return parts.join(' ');
      })
      .join('\n');
  }

  /**
   * Checks whether a candidate Hebrew word already exists in the user's vocabulary library
   * (ignoring niqqud, punctuation, and slash/parenthesis alternatives).
   */
  function findDuplicateWord(candidateHebrew, existingWords) {
    const hm = (typeof window !== 'undefined' && window.HebrewMatch) || null;
    const strip = s => String(s || '').replace(/[\u0591-\u05C7]/g, '').replace(/[׳״'"`.,…!?():־–—-]/g, ' ').replace(/\s+/g, ' ').trim();

    const getForms = (hebrewStr) => {
      if (hm) {
        return hm.getAcceptedAnswers({ hebrew: hebrewStr }).exact;
      }
      const cleaned = strip(hebrewStr);
      return cleaned ? [cleaned] : [];
    };

    const candForms = new Set(getForms(candidateHebrew));
    if (!candForms.size) return null;

    for (const w of (existingWords || [])) {
      const wForms = getForms(w.hebrew);
      for (const f of wForms) {
        if (candForms.has(f)) return w;
      }
    }
    return null;
  }

  const DEFAULT_VALID_CATEGORIES = ['Parashah', 'Sefarim', 'Work & Tech', 'General', 'Song'];
  const VALID_POS = ['noun', 'verb', 'adj', 'adv', 'phrase', 'idiom'];

  function buildDecodePrompt(items, availableCategories = DEFAULT_VALID_CATEGORIES) {
    const catList = Array.isArray(availableCategories) && availableCategories.length
      ? availableCategories
      : DEFAULT_VALID_CATEGORIES;

    const serialized = items.map((it, idx) => ({
      index: idx,
      inputType: it.kind === 'english' ? 'english_to_hebrew' : 'hebrew_heard_or_read',
      word: it.raw,
      context: it.context || '',
      preferredCategory: it.category && it.category !== 'auto' ? it.category : '',
      sourceBook: it.source || '',
    }));

    return [
      'You are an expert Israeli Hebrew & Torah/Rabbinic Hebrew linguist helping a developer living in Israel learn spoken Hebrew, work/tech meeting Hebrew, Parashah, Sefarim (Mussar & Halacha books), and everyday Hebrew.',
      'Each item has an "inputType":',
      '- "hebrew_heard_or_read": A Hebrew word the user heard (often rough phonetic transliteration) OR read in a book/sefer (often unpointed Hebrew). (Note: if the text is clearly an English word/phrase they want translated, handle it as English → Hebrew too.)',
      '- "english_to_hebrew": An English word or phrase (e.g. "humility", "to be addicted") that the user wants to learn how to say in natural Hebrew.',
      '',
      'Task: Turn each item into accurate Hebrew vocabulary flashcard candidate(s).',
      'Rules:',
      '1. Always include accurate, natural Hebrew with full niqqud in "hebrew".',
      '   - For "hebrew_heard_or_read": if the form is conjugated (e.g. "mitlamtim" or "zochel"), write "מִתְלַבְּטִים (לְהִתְלַבֵּט)" or "זוֹחֵל (לִזְחֹל)" so both the encountered form and infinitive are clear.',
      '   - For "english_to_hebrew": provide the most natural, idiomatic Hebrew equivalent with full niqqud (for English verbs like "to be addicted", give the natural Hebrew infinitive or key form, e.g. "לְהִתְמַכֵּר" and/or adjective "מָכוּר (לְ־)"; include essential prepositions in "note" or parentheses).',
      '2. Respect the register! If preferredCategory is "Sefarim" or sourceBook mentions a sefer / Halacha / Mussar / Gemara book, prioritize the Rabbinic/Halachic/Torah meaning or term (e.g. עֲנָוָה for humility). If Work & Tech, prioritize Israeli tech/office usage.',
      '3. Candidates: if one Hebrew word is clearly the single best match, return 1 candidate ("ambiguous": false). If phonetically ambiguous OR if an English word has 2 distinct, high-value Hebrew equivalents (e.g. verb vs. adjective like לְהִתְמַכֵּר and מָכוּר, or everyday vs. literary/Torah register), return the top 2-3 candidates ("ambiguous": true) and explain the nuance in "why" so the user can pick one or both.',
      `4. For "category", use ONLY one of: ${catList.map(c => `"${c}"`).join(', ')}. Respect preferredCategory when provided.`,
      '5. For "source", preserve sourceBook verbatim when provided (e.g. "Halacha Sefer", "Sifsei Chaim").',
      '6. For "pos", use ONLY one of: "noun", "verb", "adj", "adv", "phrase", "idiom".',
      '7. Provide the Hebrew 3-4 letter shoresh in "root" formatted with hyphens like "ז-ח-ל" (or null if loanword/no shoresh).',
      '8. Provide a short, natural Hebrew example sentence with full niqqud in "exampleHe" and its English translation in "exampleEn".',
      '9. In "note", mention Ktiv male spelling if unpointed spelling adds ו/י (format: "Ktiv male: ..."), required prepositions (e.g. takes לְ־), and useful nuance or confusable sound-alikes.',
      '10. In "why", write a crisp 5-12 word explanation of why this matches the input (or how this register/form differs from the other candidate).',
      '',
      'Return ONLY valid JSON matching this exact structure:',
      '{',
      '  "results": [',
      '    {',
      '      "index": 0,',
      '      "heard": "original input",',
      '      "ambiguous": false,',
      '      "candidates": [',
      '        {',
      '          "hebrew": "זוֹחֵל (לִזְחֹל)",',
      '          "transliteration": "zochel (lizchol)",',
      '          "english": "crawling / slithering (to crawl)",',
      '          "category": "General",',
      '          "source": "General",',
      '          "root": "ז-ח-ל",',
      '          "pos": "verb",',
      '          "exampleHe": "הַנָּחָשׁ זוֹחֵל בְּשֶׁקֶט עַל הָאֲדָמָה.",',
      '          "exampleEn": "The snake crawls quietly on the ground.",',
      '          "note": "Fem: זוֹחֶלֶת. Plural noun זוֹחֲלִים = reptiles.",',
      '          "why": "Matches crawling in the context of a snake"',
      '        }',
      '      ]',
      '    }',
      '  ]',
      '}',
      '',
      'Items to process:',
      JSON.stringify(serialized, null, 2),
    ].join('\n');
  }

  function sanitizeCandidate(c, fallbackCat, fallbackSource, availableCategories = DEFAULT_VALID_CATEGORIES) {
    const validCats = Array.isArray(availableCategories) && availableCategories.length
      ? availableCategories
      : DEFAULT_VALID_CATEGORIES;
    const cat = validCats.includes(c?.category)
      ? c.category
      : (validCats.includes(fallbackCat) ? fallbackCat : 'General');
    const pos = VALID_POS.includes(c?.pos) ? c.pos : 'noun';
    const src = String(fallbackSource || c?.source || (cat === 'Work & Tech' ? 'Work Meeting' : cat)).trim();
    return {
      hebrew: String(c?.hebrew || '').trim(),
      transliteration: String(c?.transliteration || '').trim(),
      english: String(c?.english || '').trim(),
      category: cat,
      source: src,
      root: c?.root ? String(c.root).trim() : null,
      pos,
      exampleHe: String(c?.exampleHe || '').trim(),
      exampleEn: String(c?.exampleEn || '').trim(),
      note: String(c?.note || '').trim(),
      why: String(c?.why || '').trim(),
    };
  }

  function extractJsonText(raw) {
    const trimmed = String(raw || '').trim();
    const fence = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
    return fence ? fence[1].trim() : trimmed;
  }

  async function callGemini({ apiKey, model, prompt, fetchFn = fetch }) {
    const cleanKey = String(apiKey || '').trim();
    const cleanModel = String(model || DEFAULT_AI_CONFIG.model).trim() || DEFAULT_AI_CONFIG.model;
    if (!cleanKey) throw new Error('Enter a Gemini API key in Settings first.');

    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(cleanModel)}:generateContent`;
    const res = await fetchFn(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': cleanKey,
      },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: {
          temperature: 0.2,
          responseMimeType: 'application/json',
        },
      }),
    });

    if (!res.ok) {
      let detail = '';
      try {
        const errData = await res.json();
        detail = errData?.error?.message || '';
      } catch {
        // ignore
      }
      if (res.status === 400 && /API key/i.test(detail)) {
        throw new Error('Invalid Gemini API key. Double-check your key in Settings.');
      }
      if (res.status === 401 || res.status === 403) {
        throw new Error(`Gemini API key rejected (${res.status})${detail ? `: ${detail}` : ''}`);
      }
      if (res.status === 404) {
        throw new Error(`Model "${cleanModel}" is unavailable (404). Try switching model in Settings.`);
      }
      if (res.status === 429) {
        throw new Error('Gemini free-tier rate limit reached (429). Wait a minute and try again.');
      }
      throw new Error(`Gemini API error (${res.status})${detail ? `: ${detail}` : ''}`);
    }

    const data = await res.json();
    const text = data?.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('') || '';
    if (!text) {
      throw new Error('Gemini returned an empty response. Try again.');
    }
    return text;
  }

  async function testApiKey({ apiKey, model, fetchFn = fetch }) {
    const raw = await callGemini({
      apiKey,
      model,
      prompt: 'Reply with JSON: {"ok": true}',
      fetchFn,
    });
    const parsed = JSON.parse(extractJsonText(raw));
    if (!parsed || parsed.ok !== true) {
      throw new Error('Unexpected response from Gemini API.');
    }
    return true;
  }

  async function decodeHeardWords({
    items,
    apiKey,
    model,
    existingWords = [],
    availableCategories = DEFAULT_VALID_CATEGORIES,
    fetchFn = fetch,
  }) {
    if (!Array.isArray(items) || !items.length) {
      throw new Error('Add at least one word to decode.');
    }
    // Cap batch size to 12 per call for high accuracy and fast response
    const batch = items.slice(0, 12);
    const prompt = buildDecodePrompt(batch, availableCategories);
    const rawText = await callGemini({ apiKey, model, prompt, fetchFn });
    const parsed = JSON.parse(extractJsonText(rawText));

    if (!parsed || !Array.isArray(parsed.results)) {
      throw new Error('Could not parse decoded flashcards from Gemini.');
    }

    return parsed.results.map((entry, idx) => {
      const srcItem = batch[typeof entry.index === 'number' ? entry.index : idx] || batch[idx] || { raw: entry.heard || '', context: '', category: 'auto', source: '' };
      const candidates = (Array.isArray(entry.candidates) ? entry.candidates : [])
        .map(c => sanitizeCandidate(c, srcItem.category, srcItem.source, availableCategories))
        .filter(c => c.hebrew && c.english)
        .map(c => {
          const dup = findDuplicateWord(c.hebrew, existingWords);
          return {
            ...c,
            duplicateOf: dup ? { id: dup.id, hebrew: dup.hebrew, english: dup.english } : null,
          };
        });

      return {
        inboxId: srcItem.id || null,
        heard: srcItem.raw || entry.heard || '',
        context: srcItem.context || '',
        source: srcItem.source || '',
        kind: srcItem.kind === 'english' ? 'english' : 'hebrew',
        ambiguous: !!entry.ambiguous || candidates.length > 1,
        candidates,
      };
    });
  }

  const api = {
    AI_CONFIG_KEY,
    AVAILABLE_MODELS,
    DEFAULT_AI_CONFIG,
    loadAiConfig,
    saveAiConfig,
    isAiConfigured,
    parseHeardInput,
    formatInboxForCopy,
    findDuplicateWord,
    testApiKey,
    decodeHeardWords,
  };

  if (typeof window !== 'undefined') {
    window.HebrewAI = api;
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})();
