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
  function parseHeardInput(rawText, sharedContext = '', defaultCategory = 'auto') {
    const lines = String(rawText || '')
      .split(/[\n,;]+/)
      .map(s => s.trim())
      .filter(Boolean);

    const out = [];
    const ctxFallback = String(sharedContext || '').trim();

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
        if (it.category && it.category !== 'auto') parts.push(`[${it.category}]`);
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

  const VALID_CATEGORIES = ['Parashah', 'Sifsei Chaim', 'Work & Tech', 'General', 'Song'];
  const VALID_POS = ['noun', 'verb', 'adj', 'adv', 'phrase', 'idiom'];

  function buildDecodePrompt(items) {
    const serialized = items.map((it, idx) => ({
      index: idx,
      heard: it.raw,
      context: it.context || '',
      preferredCategory: it.category && it.category !== 'auto' ? it.category : '',
    }));

    return [
      'You are an expert Israeli Hebrew linguist and language teacher helping a developer living in Israel learn spoken Hebrew, work/tech meeting Hebrew, Parashah, Sifsei Chaim, and everyday Hebrew.',
      'The user jotted down words they heard (often in rough phonetic transliteration, or Hebrew without niqqud) with optional brief context.',
      '',
      'Task: Decode each item into accurate Hebrew vocabulary flashcard candidate(s).',
      'Rules:',
      '1. Always include accurate, natural Hebrew with full niqqud in "hebrew". If the heard form is conjugated (e.g. "mitlamtim" or "zochel"), write "מִתְלַבְּטִים (לְהִתְלַבֵּט)" or "זוֹחֵל (לִזְחֹל)" so both the heard form and infinitive are clear.',
      '2. If a heard word is unambiguous (or context clearly resolves it), return 1 candidate (mark "ambiguous": false).',
      '3. If a heard word is phonetically ambiguous without enough context (e.g. "sochel" could be זוֹחֵל crawling, סוּכַּל thwarted, or סוֹבֵל suffering; or "lehafil" could be לְהַפְעִיל activate vs לְהַפִּיל crash), return the top 2-3 most likely candidates in "candidates" and set "ambiguous": true so the user can choose the exact one they meant!',
      '4. For "category", use ONLY one of: "Parashah", "Sifsei Chaim", "Work & Tech", "General", "Song". Respect preferredCategory when provided.',
      '5. For "pos", use ONLY one of: "noun", "verb", "adj", "adv", "phrase", "idiom".',
      '6. Provide the Hebrew 3-4 letter shoresh in "root" formatted with hyphens like "ז-ח-ל" (or null if loanword/no shoresh).',
      '7. Provide a short, natural modern Israeli Hebrew example sentence with full niqqud in "exampleHe" and its English translation in "exampleEn".',
      '8. In "note", mention Ktiv male spelling if unpointed spelling adds ו/י (format: "Ktiv male: ..."), plus useful work/slang nuance or confusable sound-alikes.',
      '9. In "why", write a crisp 5-12 word explanation of why this matches what they heard.',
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
      'Items to decode:',
      JSON.stringify(serialized, null, 2),
    ].join('\n');
  }

  function sanitizeCandidate(c, fallbackCat) {
    const cat = VALID_CATEGORIES.includes(c?.category)
      ? c.category
      : (VALID_CATEGORIES.includes(fallbackCat) ? fallbackCat : 'General');
    const pos = VALID_POS.includes(c?.pos) ? c.pos : 'noun';
    return {
      hebrew: String(c?.hebrew || '').trim(),
      transliteration: String(c?.transliteration || '').trim(),
      english: String(c?.english || '').trim(),
      category: cat,
      source: String(c?.source || (cat === 'Work & Tech' ? 'Work Meeting' : cat)).trim(),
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

  async function decodeHeardWords({ items, apiKey, model, existingWords = [], fetchFn = fetch }) {
    if (!Array.isArray(items) || !items.length) {
      throw new Error('Add at least one heard word to decode.');
    }
    // Cap batch size to 12 per call for high accuracy and fast response
    const batch = items.slice(0, 12);
    const prompt = buildDecodePrompt(batch);
    const rawText = await callGemini({ apiKey, model, prompt, fetchFn });
    const parsed = JSON.parse(extractJsonText(rawText));

    if (!parsed || !Array.isArray(parsed.results)) {
      throw new Error('Could not parse decoded flashcards from Gemini.');
    }

    return parsed.results.map((entry, idx) => {
      const srcItem = batch[typeof entry.index === 'number' ? entry.index : idx] || batch[idx] || { raw: entry.heard || '', context: '', category: 'auto' };
      const candidates = (Array.isArray(entry.candidates) ? entry.candidates : [])
        .map(c => sanitizeCandidate(c, srcItem.category))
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
