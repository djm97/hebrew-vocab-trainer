(() => {
  'use strict';

  const STORAGE_KEY = 'shalosh_bayom_v1';
  const DAY_MS = 24 * 60 * 60 * 1000;
  const ROLLOVER_HOUR = 4; // Anki-style 4:00 AM local daily rollover
  const MASTERED_INTERVAL_DAYS = 21;

  // ---------- Helpers ----------
  function studyDayStartMs(dateOrMs = Date.now(), offsetDays = 0) {
    const d = new Date(dateOrMs);
    if (d.getHours() < ROLLOVER_HOUR) {
      d.setDate(d.getDate() - 1);
    }
    d.setHours(ROLLOVER_HOUR, 0, 0, 0);
    if (offsetDays) d.setDate(d.getDate() + offsetDays);
    return d.getTime();
  }

  function todayKey(offsetDays = 0) {
    const d = new Date(studyDayStartMs(Date.now(), offsetDays));
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function formatPrettyDate() {
    return new Date().toLocaleDateString('en-US', {
      weekday: 'long',
      month: 'long',
      day: 'numeric',
    });
  }

  function stripNiqqud(str) {
    if (!str) return '';
    // Removes Hebrew cantillation marks and vowel points (U+0591–U+05C7)
    return str.replace(/[\u0591-\u05C7]/g, '');
  }

  function displayHe(str) {
    return state.settings.showNiqqud ? (str || '') : stripNiqqud(str || '');
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  const CUSTOM_CATEGORY_PALETTE = ['#2A7B88', '#3F5D99', '#6B7D3B', '#9E4B63', '#52687A'];

  function allCategories() {
    const map = new Map();
    for (const c of (window.VOCAB_CATEGORIES || [])) {
      map.set(c.id, c);
    }
    const customList = (typeof state !== 'undefined' && state && Array.isArray(state.customCategories))
      ? state.customCategories
      : [];
    for (const c of customList) {
      if (c && c.id && !map.has(c.id)) {
        map.set(c.id, c);
      }
    }
    // Safety net: ensure any category referenced on an existing word is always selectable
    const wordsList = (typeof state !== 'undefined' && state && Array.isArray(state.words)) ? state.words : [];
    for (const w of wordsList) {
      if (w && w.category && !map.has(w.category)) {
        map.set(w.category, {
          id: w.category,
          label: w.category,
          he: '',
          color: CUSTOM_CATEGORY_PALETTE[map.size % CUSTOM_CATEGORY_PALETTE.length],
        });
      }
    }
    return [...map.values()];
  }

  function categoryMeta(catId) {
    return allCategories().find(c => c.id === catId) || {
      id: catId,
      label: catId,
      he: '',
      color: '#264653',
    };
  }

  function catPillClass(catId) {
    if (catId === 'Parashah') return 'cat-parashah';
    if (catId === 'Sefarim' || catId === 'Sifsei Chaim') return 'cat-sifsei';
    if (catId === 'Work & Tech') return 'cat-work';
    if (catId === 'General') return 'cat-general';
    if (catId === 'Song') return 'cat-song';
    return 'cat-custom';
  }

  function addCustomCategory(rawName) {
    const clean = String(rawName || '').trim().replace(/\s+/g, ' ');
    if (!clean) return null;
    const existing = allCategories().find(
      c => c.id.toLowerCase() === clean.toLowerCase() || c.label.toLowerCase() === clean.toLowerCase()
    );
    if (existing) return existing.id;

    if (!Array.isArray(state.customCategories)) state.customCategories = [];
    const color = CUSTOM_CATEGORY_PALETTE[state.customCategories.length % CUSTOM_CATEGORY_PALETTE.length];
    state.customCategories.push({ id: clean, label: clean, he: '', color });
    saveState({ isSettings: true });
    populateCategoryDropdowns();
    if (activeView === 'today') renderTodayView();
    if (activeView === 'library') renderLibraryView();
    showToast(`Added "${clean}" collection!`);
    return clean;
  }

  function uid(prefix = 'custom') {
    return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  }

  // ---------- Default State & Persistence ----------
  function defaultState() {
    return {
      version: 1,
      words: JSON.parse(JSON.stringify(window.INITIAL_VOCAB || [])),
      srs: {}, // HE->EN (reading): wordId -> { reps, interval, ease, due, lapses, lastReviewed, introducedOn }
      srsWrite: {}, // EN->HE (writing Hebrew): wordId -> { reps, interval, ease, due, lapses, lastReviewed, introducedOn }
      srsPronounce: {}, // Unpointed HE -> phonetic pronunciation: wordId -> { reps, interval, ease, due, lapses, lastReviewed, introducedOn }
      deletedIds: [],
      customCategories: [], // [{ id, label, he, color }]
      heardInbox: [], // [{ id, raw, context, category, source, createdAt }]
      deletedHeardIds: [],
      settings: {
        dailyGoal: 3,
        showNiqqud: true,
        showTranslit: false,
        flashcardDirection: 'he-en', // 'he-en' | 'en-he' | 'mixed'
        quizDirection: 'mixed', // 'mixed' | 'he-en' | 'en-he'
        theme: 'light',
      },
      ui: {
        selectedCategory: 'all',
      },
      daily: {
        date: todayKey(),
        plannedIds: [], // IDs queued for today
        introducedIds: [], // New words first studied today
      },
      activity: {}, // 'YYYY-MM-DD' -> { reviews: number, newWords: number }
      updatedAt: 0,
      settingsUpdatedAt: 0,
      resetAt: 0,
    };
  }

  function normalizeState(parsed) {
    const base = defaultState();
    const deletedSet = new Set(Array.isArray(parsed.deletedIds) ? parsed.deletedIds : []);
    let words = Array.isArray(parsed.words) && parsed.words.length ? [...parsed.words] : base.words;

    // Auto-merge newly added default words, refresh notes, and migrate legacy categories
    const byId = new Map(words.map(w => [w.id, w]));
    const newDefaults = [];
    for (const def of base.words) {
      if (deletedSet.has(def.id)) continue;
      if (!byId.has(def.id)) {
        newDefaults.push(def);
      } else {
        const cur = byId.get(def.id);
        if (!cur.note && def.note) cur.note = def.note;
        if (cur.category === 'General & Song') {
          cur.category = def.category;
          if (cur.source === 'Song / Context') cur.source = def.source;
        } else if (cur.category === 'Sifsei Chaim') {
          cur.category = 'Sefarim';
          if (cur.source === 'Ashrei (Mincha)') cur.source = def.source;
        }
      }
    }
    for (const w of words) {
      if (w.category === 'General & Song') {
        w.category = 'General';
      } else if (w.category === 'Sifsei Chaim') {
        w.category = 'Sefarim';
        if (!w.source || w.source === 'Ashrei (Mincha)') w.source = 'Sifsei Chaim';
      }
    }
    if (newDefaults.length) {
      words = [...words, ...newDefaults];
    }

    const ui = { ...base.ui, ...(parsed.ui || {}) };
    if (ui.selectedCategory === 'General & Song') ui.selectedCategory = 'all';
    if (ui.selectedCategory === 'Sifsei Chaim') ui.selectedCategory = 'Sefarim';

    const customCategories = Array.isArray(parsed.customCategories)
      ? parsed.customCategories.filter(c => c && c.id && c.label && c.id !== 'General & Song' && c.id !== 'Sifsei Chaim')
      : [];

    const deletedHeardSet = new Set(Array.isArray(parsed.deletedHeardIds) ? parsed.deletedHeardIds : []);
    const heardInbox = Array.isArray(parsed.heardInbox)
      ? parsed.heardInbox
          .filter(it => it && it.id && it.raw && !deletedHeardSet.has(it.id))
          .map(it => {
            const copy = { ...it };
            if (copy.category === 'General & Song') copy.category = 'General';
            if (copy.category === 'Sifsei Chaim') {
              copy.category = 'Sefarim';
              if (!copy.source) copy.source = 'Sifsei Chaim';
            }
            return copy;
          })
      : [];

    return {
      ...base,
      ...parsed,
      settings: { ...base.settings, ...(parsed.settings || {}) },
      ui,
      daily: { ...base.daily, ...(parsed.daily || {}) },
      srs: parsed.srs || {},
      srsWrite: parsed.srsWrite || {},
      srsPronounce: parsed.srsPronounce || {},
      activity: parsed.activity || {},
      deletedIds: [...deletedSet],
      customCategories,
      heardInbox,
      deletedHeardIds: [...deletedHeardSet],
      words,
      updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : 0,
      settingsUpdatedAt: typeof parsed.settingsUpdatedAt === 'number' ? parsed.settingsUpdatedAt : 0,
      resetAt: typeof parsed.resetAt === 'number' ? parsed.resetAt : 0,
    };
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return defaultState();
      return normalizeState(JSON.parse(raw));
    } catch {
      return defaultState();
    }
  }

  let state = loadState();

  // ---------- GitHub Sync Controller ----------
  const ghSync = window.GitHubSync || null;
  let syncCfg = ghSync ? ghSync.loadConfig() : {
    repo: 'djm97/hebrew-vocab-progress',
    branch: 'main',
    path: 'progress.json',
    token: '',
    autoSync: true,
    lastSyncedAt: null,
    lastSyncedSha: null,
    lastSyncedHash: null,
    pendingPush: false,
  };

  const syncRuntime = {
    status: 'idle', // 'idle' | 'syncing' | 'synced' | 'pending' | 'offline' | 'error'
    error: '',
    inFlight: false,
    queuedMode: null,
    debounceTimer: null,
    lastPullCheck: 0,
  };

  function formatRelativeSyncTime(ts) {
    if (!ts) return 'Never synced yet';
    const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (diffSec < 45) return 'Synced just now';
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return `Synced ${diffMin}m ago`;
    const diffHr = Math.floor(diffMin / 60);
    if (diffHr < 24) return `Synced ${diffHr}h ago`;
    return `Synced ${new Date(ts).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`;
  }

  function computeVisualSyncStatus() {
    if (!ghSync || !ghSync.isConfigured(syncCfg)) return 'disconnected';
    if (syncRuntime.inFlight) return 'syncing';
    if (syncRuntime.status === 'error') return 'error';
    if (typeof navigator !== 'undefined' && !navigator.onLine) return 'offline';
    if (syncCfg.pendingPush) return 'pending';
    return 'synced';
  }

  function updateSyncUI() {
    const visual = computeVisualSyncStatus();

    // Topbar pill
    const pill = document.getElementById('syncStatusBtn');
    const pillLabel = document.getElementById('syncStatusLabel');
    if (pill && pillLabel) {
      if (visual === 'disconnected') {
        pill.classList.add('hidden');
      } else {
        pill.classList.remove('hidden', 'is-synced', 'is-syncing', 'is-pending', 'is-error');
        if (visual === 'syncing') {
          pill.classList.add('is-syncing');
          pillLabel.textContent = 'Syncing…';
          pill.title = 'Syncing progress with GitHub…';
        } else if (visual === 'error') {
          pill.classList.add('is-error');
          pillLabel.textContent = 'Sync error';
          pill.title = syncRuntime.error || 'GitHub sync failed — click to open Settings';
        } else if (visual === 'offline') {
          pill.classList.add('is-pending');
          pillLabel.textContent = 'Offline';
          pill.title = syncCfg.pendingPush
            ? 'Offline — changes queued to sync when back online'
            : 'Offline — working from local cache';
        } else if (visual === 'pending') {
          pill.classList.add('is-pending');
          pillLabel.textContent = 'Pending';
          pill.title = 'Unsynced changes — click to sync now';
        } else {
          pill.classList.add('is-synced');
          pillLabel.textContent = 'Synced';
          pill.title = `${formatRelativeSyncTime(syncCfg.lastSyncedAt)} (${syncCfg.repo}) — click to sync now`;
        }
      }
    }

    // Settings card
    const badge = document.getElementById('ghSyncBadge');
    const statusText = document.getElementById('ghSyncStatusText');
    const syncNowBtn = document.getElementById('ghSyncNowBtn');
    const pullBtn = document.getElementById('ghPullBtn');
    const pushBtn = document.getElementById('ghPushBtn');
    const disconnectBtn = document.getElementById('ghDisconnectBtn');
    if (!badge || !statusText || !syncNowBtn) return;

    const connected = visual !== 'disconnected';
    statusText.classList.remove('is-error');
    badge.className = 'status-badge';

    if (!connected) {
      badge.classList.add('status-new');
      badge.textContent = 'Not connected';
      statusText.textContent = 'Keep your streak, review intervals, and custom words in sync between your phone and computer.';
      syncNowBtn.textContent = 'Connect & Sync';
    } else if (visual === 'syncing') {
      badge.classList.add('status-syncing');
      badge.textContent = 'Syncing…';
      statusText.textContent = `Syncing with ${syncCfg.repo} (${syncCfg.branch || 'main'})…`;
      syncNowBtn.textContent = 'Syncing…';
    } else if (visual === 'error') {
      badge.classList.add('status-error');
      badge.textContent = 'Error';
      statusText.textContent = syncRuntime.error || 'Could not reach GitHub.';
      statusText.classList.add('is-error');
      syncNowBtn.textContent = 'Retry Sync';
    } else if (visual === 'offline') {
      badge.classList.add('status-learning');
      badge.textContent = 'Offline';
      statusText.textContent = syncCfg.pendingPush
        ? 'Offline — your latest changes will push automatically when back online.'
        : `${formatRelativeSyncTime(syncCfg.lastSyncedAt)} · Offline`;
      syncNowBtn.textContent = 'Sync Now';
    } else if (visual === 'pending') {
      badge.classList.add('status-learning');
      badge.textContent = 'Pending';
      statusText.textContent = `Changes queued for ${syncCfg.repo} (${syncCfg.branch || 'main'}).`;
      syncNowBtn.textContent = 'Sync Now';
    } else {
      badge.classList.add('status-done');
      badge.textContent = 'Synced';
      statusText.textContent = `${formatRelativeSyncTime(syncCfg.lastSyncedAt)} · ${syncCfg.repo} (${syncCfg.branch || 'main'})`;
      syncNowBtn.textContent = 'Sync Now';
    }

    const busy = syncRuntime.inFlight;
    syncNowBtn.disabled = busy;
    if (pullBtn) {
      pullBtn.classList.toggle('hidden', !connected);
      pullBtn.disabled = busy;
    }
    if (pushBtn) {
      pushBtn.classList.toggle('hidden', !connected);
      pushBtn.disabled = busy;
    }
    if (disconnectBtn) {
      disconnectBtn.classList.toggle('hidden', !connected);
      disconnectBtn.disabled = busy;
    }
  }

  function renderSyncSettings() {
    const repoEl = document.getElementById('ghRepoInput');
    if (!repoEl) return;
    repoEl.value = syncCfg.repo || 'djm97/hebrew-vocab-progress';
    document.getElementById('ghBranchInput').value = syncCfg.branch || 'main';
    document.getElementById('ghPathInput').value = syncCfg.path || 'progress.json';
    document.getElementById('ghTokenInput').value = syncCfg.token || '';
    document.getElementById('ghAutoSyncToggle').checked = syncCfg.autoSync !== false;
    updateSyncUI();
  }

  function scheduleAutoSync(delayMs = 2500) {
    if (!ghSync || !ghSync.isConfigured(syncCfg) || !syncCfg.autoSync) return;
    if (syncRuntime.debounceTimer) clearTimeout(syncRuntime.debounceTimer);
    syncRuntime.debounceTimer = setTimeout(() => {
      syncRuntime.debounceTimer = null;
      if (typeof navigator === 'undefined' || navigator.onLine) {
        runGitHubSync({ mode: 'sync', silent: true });
      }
    }, delayMs);
  }

  async function runGitHubSync({ mode = 'sync', silent = false, verifyFirst = false } = {}) {
    if (!ghSync || !ghSync.isConfigured(syncCfg)) {
      if (!silent) showToast('Configure your GitHub repo and token first.');
      return false;
    }

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      syncRuntime.status = 'offline';
      syncRuntime.error = '';
      updateSyncUI();
      if (!silent) showToast('You are offline — changes will sync when back online.');
      return false;
    }

    if (syncRuntime.inFlight) {
      if (!syncRuntime.queuedMode || mode !== 'sync') {
        syncRuntime.queuedMode = mode;
      }
      return false;
    }

    if (syncRuntime.debounceTimer) {
      clearTimeout(syncRuntime.debounceTimer);
      syncRuntime.debounceTimer = null;
    }

    syncRuntime.inFlight = true;
    syncRuntime.status = 'syncing';
    syncRuntime.error = '';
    updateSyncUI();

    try {
      if (verifyFirst) {
        const repoInfo = await ghSync.verifyRepoAccess(syncCfg);
        if (!syncCfg.branch) syncCfg.branch = repoInfo.defaultBranch || 'main';
      }

      const res = await ghSync.syncWithRemote({
        cfg: syncCfg,
        localState: state,
        defaultWords: window.INITIAL_VOCAB || [],
        mode,
      });

      syncCfg.lastSyncedAt = Date.now();
      syncCfg.lastSyncedSha = res.sha;
      syncCfg.lastSyncedHash = res.hash;
      syncCfg.pendingPush = false;
      ghSync.saveConfig(syncCfg);

      syncRuntime.lastPullCheck = Date.now();
      syncRuntime.status = 'synced';
      syncRuntime.error = '';

      if (res.changedLocal || mode === 'pull') {
        state = normalizeState(res.state);
        saveState({ sync: false, touch: false });
        populateCategoryDropdowns();
        syncHeaderToggles();
        if (activeView !== 'study') {
          rerenderActiveView();
        }
      }

      if (!silent) {
        if (res.action === 'initialized') showToast('Connected & backed up progress to GitHub!');
        else if (res.action === 'pulled') showToast('Pulled latest progress from GitHub!');
        else if (res.action === 'merged') showToast('Synced & merged progress with GitHub!');
        else if (res.action === 'pushed') showToast('Pushed progress to GitHub!');
        else showToast('Already up to date with GitHub.');
      } else if (res.changedLocal) {
        showToast('Updated with latest progress from GitHub!');
      }
      return true;
    } catch (err) {
      syncRuntime.status = 'error';
      syncRuntime.error = (err && err.message) ? err.message : 'GitHub sync failed.';
      if (!silent) showToast(syncRuntime.error);
      return false;
    } finally {
      syncRuntime.inFlight = false;
      updateSyncUI();
      if (syncRuntime.queuedMode) {
        const nextMode = syncRuntime.queuedMode;
        syncRuntime.queuedMode = null;
        if (typeof navigator === 'undefined' || navigator.onLine) {
          runGitHubSync({ mode: nextMode, silent: true });
        }
      }
    }
  }

  function saveState({ sync = true, touch = true, isSettings = false, isReset = false } = {}) {
    if (touch) {
      const now = Date.now();
      state.updatedAt = now;
      if (isSettings) state.settingsUpdatedAt = now;
      if (isReset) state.resetAt = now;
    }
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      showToast('Could not save to browser storage');
    }

    if (sync && ghSync && ghSync.isConfigured(syncCfg)) {
      const currentHash = ghSync.contentHash(state);
      if (currentHash !== syncCfg.lastSyncedHash) {
        syncCfg.pendingPush = true;
        ghSync.saveConfig(syncCfg);
        updateSyncUI();
        scheduleAutoSync(2500);
      }
    }
  }

  // ---------- SM-2 Spaced Repetition Engine (3-Skill: read + pronounce + write) ----------
  function hasPronunciation(word) {
    return !!(word && word.transliteration && String(word.transliteration).trim());
  }

  function getSrs(wordId, dir = 'read') {
    if (dir === 'write') return (state.srsWrite || {})[wordId] || null;
    if (dir === 'pronounce') return (state.srsPronounce || {})[wordId] || null;
    return (state.srs || {})[wordId] || null;
  }

  function isRecordDue(rec, now = Date.now()) {
    if (!rec || !rec.lastReviewed) return false;
    if (!rec.interval || rec.interval <= 0) {
      // Intraday re-learning step (Again < 10m): exact timestamp
      return rec.due <= now;
    }
    // Day-based interval (>= 1d): due once its target study day begins (4:00 AM local),
    // and never due again on the same study day it was already reviewed.
    const todayStart = studyDayStartMs(now, 0);
    const dueDayStart = studyDayStartMs(rec.due, 0);
    const lastRevDayStart = studyDayStartMs(rec.lastReviewed, 0);
    return dueDayStart <= todayStart && lastRevDayStart < todayStart;
  }

  function dirStatus(wordId, dir = 'read') {
    const rec = getSrs(wordId, dir);
    if (!rec || (rec.reps === 0 && !rec.lastReviewed)) return 'new';
    const dueNow = isRecordDue(rec);
    if (rec.interval >= MASTERED_INTERVAL_DAYS && !dueNow) return 'mastered';
    if (dueNow) return 'due';
    return 'learning';
  }

  function wordStatus(wordId) {
    const wObj = wordById(wordId);
    const r = dirStatus(wordId, 'read');
    const w = dirStatus(wordId, 'write');
    const p = hasPronunciation(wObj) ? dirStatus(wordId, 'pronounce') : null;
    if (r === 'new' && w === 'new' && (!p || p === 'new')) return 'new';
    if (r === 'mastered' && w === 'mastered' && (!p || p === 'mastered')) return 'mastered';
    if (r === 'due' || w === 'due' || p === 'due') return 'due';
    return 'learning';
  }

  function isDue(wordId, dir = 'any') {
    if (dir === 'read' || dir === 'write' || dir === 'pronounce') {
      if (dir === 'pronounce' && !hasPronunciation(wordById(wordId))) return false;
      return isRecordDue(getSrs(wordId, dir));
    }
    return isDue(wordId, 'read') || isDue(wordId, 'write') || isDue(wordId, 'pronounce');
  }

  /**
   * Computes next SM-2 scheduling state for rating 1..4
   * 1 = Again, 2 = Hard, 3 = Good, 4 = Easy
   */
  function computeNextSrs(current, rating) {
    const now = Date.now();
    const rec = current
      ? { ...current }
      : { reps: 0, interval: 0, ease: 2.5, due: now, lapses: 0, lastReviewed: null, introducedOn: todayKey() };

    let { reps, interval, ease, lapses } = rec;

    if (rating === 1) {
      // Again: lapse / re-learn soon (10 minutes)
      reps = 0;
      interval = 0;
      lapses = (lapses || 0) + 1;
      ease = Math.max(1.3, Number((ease - 0.2).toFixed(2)));
      return {
        ...rec,
        reps,
        interval,
        ease,
        lapses,
        due: now + 10 * 60 * 1000,
        lastReviewed: now,
        introducedOn: rec.introducedOn || todayKey(),
      };
    }

    if (reps === 0) {
      if (rating === 2) interval = 1;
      else if (rating === 3) interval = 1;
      else interval = 4; // Easy
    } else if (reps === 1) {
      if (rating === 2) interval = 2;
      else if (rating === 3) interval = 3;
      else interval = 6;
    } else {
      if (rating === 2) interval = Math.max(interval + 1, Math.round(interval * 1.2));
      else if (rating === 3) interval = Math.max(interval + 1, Math.round(interval * ease));
      else interval = Math.max(interval + 2, Math.round(interval * ease * 1.3));
    }

    reps += 1;
    if (rating === 2) ease = Math.max(1.3, Number((ease - 0.14).toFixed(2)));
    else if (rating === 4) ease = Math.min(3.2, Number((ease + 0.15).toFixed(2)));
    else ease = Math.max(1.3, Number(ease.toFixed(2)));

    return {
      ...rec,
      reps,
      interval,
      ease,
      lapses,
      due: studyDayStartMs(now, interval),
      lastReviewed: now,
      introducedOn: rec.introducedOn || todayKey(),
    };
  }

  function formatIntervalPreview(current, rating) {
    if (rating === 1) return '< 10m';
    const next = computeNextSrs(current, rating);
    const d = next.interval;
    if (d === 1) return '1d';
    if (d < 30) return `${d}d`;
    const mo = (d / 30).toFixed(d >= 60 ? 0 : 1);
    return `${mo}mo`;
  }

  function formatWordInterval(wordId, dir = 'any') {
    let rec = null;
    if (dir === 'read' || dir === 'write' || dir === 'pronounce') {
      rec = getSrs(wordId, dir);
    } else {
      const candidates = ['read', 'pronounce', 'write']
        .map(d => getSrs(wordId, d))
        .filter(r => r && r.lastReviewed);
      if (candidates.length) {
        rec = candidates.reduce((best, cur) => (cur.due < best.due ? cur : best));
      }
    }
    if (!rec || !rec.lastReviewed) return '';
    if (rec.interval === 0) return '< 10m';
    if (isRecordDue(rec)) return 'due now';
    const diffDays = Math.max(1, Math.round((studyDayStartMs(rec.due, 0) - studyDayStartMs(Date.now(), 0)) / DAY_MS));
    if (diffDays === 1) return 'in 1d';
    if (diffDays < 30) return `in ${diffDays}d`;
    return `in ${Math.round(diffDays / 30)}mo`;
  }

  function recordActivity(isNew) {
    const key = todayKey();
    if (!state.activity[key]) state.activity[key] = { reviews: 0, newWords: 0 };
    state.activity[key].reviews += 1;
    if (isNew) state.activity[key].newWords += 1;
  }

  function applyRating(wordId, rating, dir = 'read') {
    if (!state.srsWrite) state.srsWrite = {};
    if (!state.srsPronounce) state.srsPronounce = {};
    const wasOverallNew =
      dirStatus(wordId, 'read') === 'new' &&
      dirStatus(wordId, 'write') === 'new' &&
      dirStatus(wordId, 'pronounce') === 'new';
    const existing = getSrs(wordId, dir);
    const next = computeNextSrs(existing, rating);
    if (dir === 'write') {
      state.srsWrite[wordId] = next;
    } else if (dir === 'pronounce') {
      state.srsPronounce[wordId] = next;
    } else {
      state.srs[wordId] = next;
    }
    recordActivity(wasOverallNew);
    if (wasOverallNew && !state.daily.introducedIds.includes(wordId)) {
      state.daily.introducedIds.push(wordId);
    }
    saveState();
    updateStreakBadge();
  }

  // ---------- Streak Calculation ----------
  function computeStreak() {
    let streak = 0;
    const today = todayKey();
    const hasToday = (state.activity[today]?.reviews || 0) > 0;
    let offset = hasToday ? 0 : -1;
    while (true) {
      const k = todayKey(offset);
      if ((state.activity[k]?.reviews || 0) > 0) {
        streak += 1;
        offset -= 1;
      } else {
        break;
      }
    }
    return streak;
  }

  // ---------- Daily Queue Management ----------
  function wordById(id) {
    return state.words.find(w => w.id === id) || null;
  }

  function filteredWordsByCategory(catId = state.ui.selectedCategory) {
    if (!catId || catId === 'all') return state.words;
    return state.words.filter(w => w.category === catId);
  }

  function ensureDailyQueue(forceRebuild = false) {
    const beforeDaily = JSON.stringify(state.daily);
    const today = todayKey();
    if (state.daily.date !== today) {
      state.daily = {
        date: today,
        plannedIds: [],
        introducedIds: [],
      };
    }

    // Remove any IDs that no longer exist
    state.daily.plannedIds = state.daily.plannedIds.filter(id => !!wordById(id));
    state.daily.introducedIds = state.daily.introducedIds.filter(id => !!wordById(id));

    const goal = state.settings.dailyGoal;
    const cat = state.ui.selectedCategory;
    const pool = filteredWordsByCategory(cat);

    // Keep words that were already introduced today
    const keepIntroduced = state.daily.introducedIds.filter(id => {
      const w = wordById(id);
      return w && (cat === 'all' || w.category === cat);
    });

    // Existing planned words matching category & still unlearned
    const keepUnstarted = forceRebuild
      ? []
      : state.daily.plannedIds.filter(id => {
          const w = wordById(id);
          return w && (cat === 'all' || w.category === cat) && !keepIntroduced.includes(id) && wordStatus(id) === 'new';
        });

    const chosen = [...new Set([...keepIntroduced, ...keepUnstarted])];
    const targetCount = Math.max(goal, keepIntroduced.length);

    if (chosen.length < targetCount) {
      // Pick fresh unlearned words, balancing slightly across categories when 'all'
      const candidates = pool.filter(w => wordStatus(w.id) === 'new' && !chosen.includes(w.id));
      if (cat === 'all') {
        const picked = pickBalancedNewWords(candidates, targetCount - chosen.length);
        chosen.push(...picked.map(w => w.id));
      } else {
        chosen.push(...candidates.slice(0, targetCount - chosen.length).map(w => w.id));
      }
    }

    state.daily.plannedIds = [...new Set([...keepIntroduced, ...chosen.slice(0, targetCount)])];
    if (JSON.stringify(state.daily) !== beforeDaily) {
      saveState({ sync: false, touch: false });
    }
    return state.daily.plannedIds.map(wordById).filter(Boolean);
  }

  function pickBalancedNewWords(candidates, count) {
    if (candidates.length <= count) return candidates;
    const buckets = {};
    for (const c of candidates) {
      if (!buckets[c.category]) buckets[c.category] = [];
      buckets[c.category].push(c);
    }
    const order = Object.keys(buckets);
    const out = [];
    let i = 0;
    while (out.length < count) {
      let added = false;
      for (const cat of order) {
        if (buckets[cat].length && out.length < count) {
          out.push(buckets[cat].shift());
          added = true;
        }
      }
      if (!added || i++ > 100) break;
    }
    return out;
  }

  function swapUnstartedTodayWords() {
    const todayIds = new Set(state.daily.plannedIds);
    const introduced = state.daily.introducedIds.filter(id => !!wordById(id));
    const cat = state.ui.selectedCategory;
    const pool = filteredWordsByCategory(cat).filter(
      w => wordStatus(w.id) === 'new' && !introduced.includes(w.id) && !todayIds.has(w.id)
    );
    const needed = Math.max(0, state.settings.dailyGoal - introduced.length);
    if (pool.length === 0) {
      showToast('No other new words left in this collection.');
      return;
    }
    const shuffled = [...pool].sort(() => Math.random() - 0.5);
    const replacement = shuffled.slice(0, needed).map(w => w.id);
    state.daily.plannedIds = [...introduced, ...replacement];
    saveState();
    renderTodayView();
    showToast('Swapped unstarted words.');
  }

  function getDueItems(catId = state.ui.selectedCategory) {
    const words = filteredWordsByCategory(catId);
    const items = [];
    for (const w of words) {
      if (isDue(w.id, 'read')) {
        items.push({ id: w.id, kind: 'review', cardMode: 'flashcard', dir: 'read', fcDir: 'he-en', due: getSrs(w.id, 'read')?.due || 0 });
      }
      if (isDue(w.id, 'pronounce')) {
        items.push({ id: w.id, kind: 'review', cardMode: 'pronounce', dir: 'pronounce', due: getSrs(w.id, 'pronounce')?.due || 0 });
      }
      if (isDue(w.id, 'write')) {
        items.push({ id: w.id, kind: 'review', cardMode: 'write', dir: 'write', due: getSrs(w.id, 'write')?.due || 0 });
      }
    }
    return items.sort((a, b) => a.due - b.due);
  }

  function getDueWords(catId = state.ui.selectedCategory, dir = 'any') {
    return filteredWordsByCategory(catId)
      .filter(w => isDue(w.id, dir))
      .sort((a, b) => {
        const aDue = Math.min(
          getSrs(a.id, 'read')?.due || Infinity,
          getSrs(a.id, 'pronounce')?.due || Infinity,
          getSrs(a.id, 'write')?.due || Infinity
        );
        const bDue = Math.min(
          getSrs(b.id, 'read')?.due || Infinity,
          getSrs(b.id, 'pronounce')?.due || Infinity,
          getSrs(b.id, 'write')?.due || Infinity
        );
        return aDue - bDue;
      });
  }

  function buildDualItemsForWords(wordList, kind = 'new') {
    // Full 3-skill cycle: 1) Read (HE→EN), 2) Pronounce (unpointed HE → vowels), 3) Write (EN→HE)
    const readItems = wordList.map(w => ({ id: w.id, kind, cardMode: 'flashcard', dir: 'read', fcDir: 'he-en' }));
    const pronounceItems = wordList
      .filter(hasPronunciation)
      .map(w => ({ id: w.id, kind, cardMode: 'pronounce', dir: 'pronounce' }));
    const writeItems = wordList.map(w => ({ id: w.id, kind, cardMode: 'write', dir: 'write' }));
    return [...readItems, ...pronounceItems, ...writeItems];
  }

  // ---------- Active Study Session ----------
  let session = {
    active: false,
    mode: 'daily', // 'daily' | 'flashcard' | 'pronounce' | 'write' | 'quiz'
    queue: [], // [{ id, kind: 'new' | 'review' | 'requeue', cardMode?: 'flashcard'|'pronounce'|'write'|'quiz', dir?: 'read'|'pronounce'|'write', fcDir?: 'he-en'|'en-he' }]
    initialTotal: 0,
    completedCount: 0,
    correctCount: 0,
    ratedCount: 0,
    newDoneCount: 0,
    flipped: false,
    showRootHint: false,
    showContextHint: false,
    fcDir: 'he-en',
    quizState: null, // { direction, options, selectedId, answered, wasCorrect }
    writeState: null, // { input, checked, result, letterHints, showRoot, revealedBlank }
    pronounceState: null, // { input, checked, result, letterHints, showVowels, showMeaning, revealedBlank }
    startedAt: 0,
  };

  function activeCardMode(item) {
    if (!item) return session.mode === 'daily' ? 'flashcard' : session.mode;
    if (session.mode === 'daily') return item.cardMode || 'flashcard';
    return session.mode;
  }

  function activeItemDir(item) {
    const mode = activeCardMode(item);
    if (mode === 'write') return 'write';
    if (mode === 'pronounce') return 'pronounce';
    if (mode === 'flashcard') return session.fcDir === 'en-he' ? 'write' : 'read';
    if (mode === 'quiz') return session.quizState?.direction === 'en-he' ? 'write' : 'read';
    return item?.dir || 'read';
  }

  function startSession({ mode = 'daily', customItems = null, extraNew = false } = {}) {
    let items = [];

    if (customItems && customItems.length) {
      items = customItems;
    } else if (extraNew) {
      const cat = state.ui.selectedCategory;
      const newPool = filteredWordsByCategory(cat).filter(
        w => wordStatus(w.id) === 'new' && !state.daily.introducedIds.includes(w.id)
      );
      if (!newPool.length) {
        showToast('No more new words in this collection!');
        return;
      }
      const picked = cat === 'all'
        ? pickBalancedNewWords(newPool, state.settings.dailyGoal)
        : newPool.slice(0, state.settings.dailyGoal);
      picked.forEach(w => {
        if (!state.daily.plannedIds.includes(w.id)) state.daily.plannedIds.push(w.id);
      });
      saveState();
      items = mode === 'daily'
        ? buildDualItemsForWords(picked, 'new')
        : picked.map(w => ({
            id: w.id,
            kind: 'new',
            cardMode: mode,
            dir: mode === 'write' ? 'write' : mode === 'pronounce' ? 'pronounce' : 'read',
          }));
    } else if (mode === 'pronounce') {
      const cat = state.ui.selectedCategory;
      const todayList = ensureDailyQueue().filter(hasPronunciation);
      const duePronounce = getDueWords(cat, 'pronounce');
      const todayNeedsPronounce = todayList.filter(w => dirStatus(w.id, 'pronounce') === 'new');
      const learnedNeedsPronounce = filteredWordsByCategory(cat).filter(
        w => hasPronunciation(w) &&
          (dirStatus(w.id, 'read') !== 'new' || dirStatus(w.id, 'write') !== 'new') &&
          dirStatus(w.id, 'pronounce') === 'new' &&
          !todayNeedsPronounce.some(t => t.id === w.id)
      );

      const seen = new Set();
      const pushUnique = (w, kind) => {
        if (!hasPronunciation(w) || seen.has(w.id)) return;
        seen.add(w.id);
        items.push({ id: w.id, kind, cardMode: 'pronounce', dir: 'pronounce' });
      };

      duePronounce.forEach(w => pushUnique(w, 'review'));
      todayNeedsPronounce.forEach(w => pushUnique(w, 'new'));
      const batchCap = Math.max(6, state.settings.dailyGoal * 2);
      for (const w of learnedNeedsPronounce) {
        if (items.length >= batchCap) break;
        pushUnique(w, 'new');
      }
      if (!items.length && todayList.length) {
        todayList.forEach(w => pushUnique(w, 'review'));
      }
    } else if (mode === 'write') {
      const cat = state.ui.selectedCategory;
      const todayList = ensureDailyQueue();
      const dueWrite = getDueWords(cat, 'write');
      const todayNeedsWrite = todayList.filter(w => dirStatus(w.id, 'write') === 'new');
      const learnedNeedsWrite = filteredWordsByCategory(cat).filter(
        w => dirStatus(w.id, 'read') !== 'new' && dirStatus(w.id, 'write') === 'new' && !todayNeedsWrite.some(t => t.id === w.id)
      );

      const seen = new Set();
      const pushUnique = (w, kind) => {
        if (seen.has(w.id)) return;
        seen.add(w.id);
        items.push({ id: w.id, kind, cardMode: 'write', dir: 'write' });
      };

      dueWrite.forEach(w => pushUnique(w, 'review'));
      todayNeedsWrite.forEach(w => pushUnique(w, 'new'));
      // Add up to 6 already-learned words that haven't been written in Hebrew yet
      const batchCap = Math.max(6, state.settings.dailyGoal * 2);
      for (const w of learnedNeedsWrite) {
        if (items.length >= batchCap) break;
        pushUnique(w, 'new');
      }
      if (!items.length && todayList.length) {
        todayList.forEach(w => pushUnique(w, 'review'));
      }
    } else if (mode === 'daily') {
      const todayList = ensureDailyQueue();
      const unlearnedRead = todayList.filter(w => dirStatus(w.id, 'read') === 'new');
      const needsPronounceToday = todayList.filter(w => hasPronunciation(w) && dirStatus(w.id, 'pronounce') === 'new');
      const needsWriteToday = todayList.filter(w => dirStatus(w.id, 'write') === 'new');
      const dueItems = getDueItems();

      const newReadIds = new Set(unlearnedRead.map(w => w.id));
      const newPronounceIds = new Set(needsPronounceToday.map(w => w.id));
      const newWriteIds = new Set(needsWriteToday.map(w => w.id));

      // 1. Read (HE->EN), 2. Pronounce (unpointed HE -> phonetic), 3. Write (EN->HE), 4. Due reviews
      items = [
        ...unlearnedRead.map(w => ({ id: w.id, kind: 'new', cardMode: 'flashcard', dir: 'read', fcDir: 'he-en' })),
        ...needsPronounceToday.map(w => ({ id: w.id, kind: 'new', cardMode: 'pronounce', dir: 'pronounce' })),
        ...needsWriteToday.map(w => ({ id: w.id, kind: 'new', cardMode: 'write', dir: 'write' })),
        ...dueItems.filter(it =>
          !(it.dir === 'read' && newReadIds.has(it.id)) &&
          !(it.dir === 'pronounce' && newPronounceIds.has(it.id)) &&
          !(it.dir === 'write' && newWriteIds.has(it.id))
        ),
      ];

      // If everything today is already done, let them practice today's words across all 3 skills!
      if (!items.length && todayList.length) {
        items = buildDualItemsForWords(todayList, 'review');
      }
    } else {
      const todayList = ensureDailyQueue();
      const unlearnedToday = todayList.filter(w => !state.daily.introducedIds.includes(w.id));
      const dueList = getDueWords();

      items = [
        ...unlearnedToday.map(w => ({ id: w.id, kind: 'new' })),
        ...dueList
          .filter(w => !unlearnedToday.some(u => u.id === w.id))
          .map(w => ({ id: w.id, kind: 'review' })),
      ];

      if (!items.length && todayList.length) {
        items = todayList.map(w => ({ id: w.id, kind: 'review' }));
      }
    }

    if (!items.length) {
      showToast('Nothing to study right now — add words in the Library!');
      return;
    }

    session = {
      active: true,
      mode,
      queue: items,
      initialTotal: items.length,
      completedCount: 0,
      correctCount: 0,
      ratedCount: 0,
      newDoneCount: 0,
      flipped: false,
      showRootHint: false,
      showContextHint: false,
      fcDir: 'he-en',
      quizState: null,
      writeState: null,
      pronounceState: null,
      startedAt: Date.now(),
    };

    prepareCurrentItem();
    switchView('study');
    renderStudyView();
  }

  function currentSessionItem() {
    return session.queue[0] || null;
  }

  function prepareCurrentItem() {
    session.flipped = false;
    session.showRootHint = false;
    session.showContextHint = false;
    session.quizState = null;
    session.writeState = null;
    session.pronounceState = null;

    const item = currentSessionItem();
    if (!item) return;

    const mode = activeCardMode(item);
    if (mode === 'quiz') {
      session.quizState = buildQuizQuestion(wordById(item.id));
    } else if (mode === 'write') {
      session.writeState = {
        input: '',
        checked: false,
        result: null,
        letterHints: 0,
        showRoot: false,
        revealedBlank: false,
      };
    } else if (mode === 'pronounce') {
      session.pronounceState = {
        input: '',
        checked: false,
        result: null,
        letterHints: 0,
        showVowels: false,
        showMeaning: false,
        revealedBlank: false,
      };
    } else {
      if (session.mode === 'daily' && item.fcDir) {
        session.fcDir = item.fcDir;
      } else {
        const pref = state.settings.flashcardDirection || 'he-en';
        session.fcDir = pref === 'mixed' ? (Math.random() < 0.5 ? 'he-en' : 'en-he') : pref;
      }
    }
  }

  function buildQuizQuestion(target) {
    if (!target) return null;
    const pref = state.settings.quizDirection;
    const direction = pref === 'mixed'
      ? (Math.random() < 0.5 ? 'he-en' : 'en-he')
      : pref;

    // Pick smart distractors: prefer same category & part of speech
    const others = state.words.filter(w => w.id !== target.id);
    const sameCatPos = others.filter(w => w.category === target.category && w.pos === target.pos);
    const sameCat = others.filter(w => w.category === target.category && w.pos !== target.pos);
    const rest = others.filter(w => w.category !== target.category);

    const shuffle = arr => [...arr].sort(() => Math.random() - 0.5);
    const candidates = [...shuffle(sameCatPos), ...shuffle(sameCat), ...shuffle(rest)];
    const distractors = [];
    const usedLabels = new Set([direction === 'he-en' ? target.english.toLowerCase() : stripNiqqud(target.hebrew)]);

    for (const c of candidates) {
      const key = direction === 'he-en' ? c.english.toLowerCase() : stripNiqqud(c.hebrew);
      if (!usedLabels.has(key)) {
        usedLabels.add(key);
        distractors.push(c);
      }
      if (distractors.length === 3) break;
    }

    const options = shuffle([target, ...distractors]);
    return {
      direction,
      options,
      selectedId: null,
      answered: false,
      wasCorrect: false,
    };
  }

  function handleRateCard(rating) {
    const item = currentSessionItem();
    if (!item) return;

    const dir = activeItemDir(item);
    const wasNew = dirStatus(item.id, dir) === 'new';
    applyRating(item.id, rating, dir);

    session.ratedCount += 1;
    if (rating >= 3) session.correctCount += 1;

    session.queue.shift();

    if (rating === 1) {
      // Re-queue inside this session preserving cardMode & dir so the user actually nails it
      const insertAt = Math.min(session.queue.length, 2);
      session.queue.splice(insertAt, 0, {
        ...item,
        kind: 'requeue',
      });
      showToast('Re-queued for another try shortly.');
    } else {
      session.completedCount += 1;
      if (wasNew) session.newDoneCount += 1;
    }

    prepareCurrentItem();
    renderStudyView();
  }

  function handleQuizAnswer(optionId) {
    const item = currentSessionItem();
    if (!item || !session.quizState || session.quizState.answered) return;
    const isCorrect = optionId === item.id;
    session.quizState.selectedId = optionId;
    session.quizState.answered = true;
    session.quizState.wasCorrect = isCorrect;

    const dir = session.quizState.direction === 'en-he' ? 'write' : 'read';
    const wasNew = dirStatus(item.id, dir) === 'new';
    applyRating(item.id, isCorrect ? 3 : 1, dir);

    session.ratedCount += 1;
    if (isCorrect) {
      session.correctCount += 1;
      if (wasNew) session.newDoneCount += 1;
    }

    renderStudyView();
  }

  function advanceQuizNext() {
    const item = currentSessionItem();
    if (!item || !session.quizState?.answered) return;
    const isCorrect = session.quizState.wasCorrect;
    session.queue.shift();
    if (!isCorrect) {
      const insertAt = Math.min(session.queue.length, 2);
      session.queue.splice(insertAt, 0, { ...item, kind: 'requeue' });
    } else {
      session.completedCount += 1;
    }
    prepareCurrentItem();
    renderStudyView();
  }

  function handleWriteSubmit(rawInput, { reveal = false } = {}) {
    const item = currentSessionItem();
    const word = item ? wordById(item.id) : null;
    if (!item || !word || !session.writeState || session.writeState.checked) return;

    const trimmed = String(rawInput || '').trim();
    if (!trimmed && !reveal) {
      showToast('Type the Hebrew word, or tap Reveal Answer.');
      const inp = document.getElementById('writeHebrewInput');
      if (inp) inp.focus();
      return;
    }

    const matcher = window.HebrewMatch;
    const result = matcher
      ? matcher.checkHebrewAnswer(trimmed, word)
      : {
          verdict: stripNiqqud(trimmed) === stripNiqqud(word.hebrew) ? 'exact' : 'wrong',
          isCorrect: stripNiqqud(trimmed) === stripNiqqud(word.hebrew),
          matchedTarget: stripNiqqud(word.hebrew),
          preferredTarget: stripNiqqud(word.hebrew),
          userNormalized: stripNiqqud(trimmed),
          diff: [],
          feedback: stripNiqqud(trimmed) === stripNiqqud(word.hebrew) ? 'Exact match!' : 'Check the spelling below.',
        };

    session.writeState.input = trimmed;
    session.writeState.checked = true;
    session.writeState.revealedBlank = reveal && !trimmed;
    session.writeState.result = reveal && !trimmed
      ? { ...result, isCorrect: false, verdict: 'wrong', feedback: 'Study the spelling below — it will come back shortly.' }
      : result;

    renderStudyView();
  }

  function suggestedWriteRating(ws) {
    if (!ws || !ws.result || !ws.result.isCorrect) return 1;
    if (ws.letterHints > 0 || ws.result.verdict === 'sofit') return 2;
    return 3;
  }

  function handleWriteConfirm(rating) {
    const item = currentSessionItem();
    if (!item || !session.writeState?.checked) return;

    const wasNew = dirStatus(item.id, 'write') === 'new';
    applyRating(item.id, rating, 'write');

    session.ratedCount += 1;
    if (rating >= 3) session.correctCount += 1;

    session.queue.shift();
    if (rating === 1) {
      const insertAt = Math.min(session.queue.length, 2);
      session.queue.splice(insertAt, 0, { ...item, kind: 'requeue', cardMode: 'write', dir: 'write' });
      showToast('Re-queued to write again shortly.');
    } else {
      session.completedCount += 1;
      if (wasNew) session.newDoneCount += 1;
    }

    prepareCurrentItem();
    renderStudyView();
  }

  function unpointedHebrewPrompt(word) {
    const rawHe = String(word?.hebrew || '').trim();
    if (!rawHe) return '';
    // Always display unpointed modern Hebrew (ktiv male) so vowels are NOT given away!
    if (window.HebrewMatch && typeof window.HebrewMatch.toKtivMale === 'function') {
      return stripNiqqud(window.HebrewMatch.toKtivMale(rawHe));
    }
    return stripNiqqud(rawHe);
  }

  function renderSpeakButton(hebrewText, { small = false, label = 'Listen' } = {}) {
    const pm = window.PronounceMatch;
    if (!pm || !pm.isSpeechSupported() || !hebrewText) return '';
    return `<button type="button" class="speak-btn ${small ? 'speak-btn-sm' : ''}" data-speak-he="${escapeHtml(hebrewText)}" title="Hear Hebrew pronunciation (S)">🔊 ${escapeHtml(label)}</button>`;
  }

  function bindSpeakButtons(root) {
    const pm = window.PronounceMatch;
    if (!root || !pm || !pm.isSpeechSupported()) return;
    root.querySelectorAll('[data-speak-he]').forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation();
        const he = btn.dataset.speakHe || '';
        if (!he) return;
        const ok = pm.speakHebrew(he, {
          primaryOnly: true,
          onStart: () => btn.classList.add('is-speaking'),
          onEnd: () => btn.classList.remove('is-speaking'),
        });
        if (!ok) showToast('Hebrew speech synthesis is unavailable in this browser.');
      });
    });
  }

  function handlePronounceSubmit(rawInput, { reveal = false } = {}) {
    const item = currentSessionItem();
    const word = item ? wordById(item.id) : null;
    if (!item || !word || !session.pronounceState || session.pronounceState.checked) return;

    const trimmed = String(rawInput || '').trim();
    if (!trimmed && !reveal) {
      showToast('Type how you pronounce this word, or tap Reveal Answer.');
      const inp = document.getElementById('pronounceInput');
      if (inp) inp.focus();
      return;
    }

    const pm = window.PronounceMatch;
    const result = pm
      ? pm.checkPronunciationAnswer(trimmed, word)
      : {
          verdict: trimmed.toLowerCase() === String(word.transliteration || '').trim().toLowerCase() ? 'exact' : 'wrong',
          isCorrect: trimmed.toLowerCase() === String(word.transliteration || '').trim().toLowerCase(),
          preferredTarget: word.transliteration || '',
          matchedTarget: word.transliteration || '',
          userCleaned: trimmed.toLowerCase(),
          userVowels: [],
          targetVowels: [],
          diff: [],
          feedback: trimmed.toLowerCase() === String(word.transliteration || '').trim().toLowerCase()
            ? 'Spot-on pronunciation!'
            : 'Check the pronunciation below.',
        };

    session.pronounceState.input = trimmed;
    session.pronounceState.checked = true;
    session.pronounceState.revealedBlank = reveal && !trimmed;
    session.pronounceState.result = reveal && !trimmed
      ? { ...result, isCorrect: false, verdict: 'wrong', feedback: 'Study the niqqud & sound below — it will come back shortly.' }
      : result;

    renderStudyView();
  }

  function suggestedPronounceRating(ps) {
    if (!ps || !ps.result || !ps.result.isCorrect) return 1;
    if (ps.letterHints > 0 || ps.showVowels) return 2;
    return 3;
  }

  function handlePronounceConfirm(rating) {
    const item = currentSessionItem();
    if (!item || !session.pronounceState?.checked) return;

    const wasNew = dirStatus(item.id, 'pronounce') === 'new';
    applyRating(item.id, rating, 'pronounce');

    session.ratedCount += 1;
    if (rating >= 3) session.correctCount += 1;

    session.queue.shift();
    if (rating === 1) {
      const insertAt = Math.min(session.queue.length, 2);
      session.queue.splice(insertAt, 0, { ...item, kind: 'requeue', cardMode: 'pronounce', dir: 'pronounce' });
      showToast('Re-queued to pronounce again shortly.');
    } else {
      session.completedCount += 1;
      if (wasNew) session.newDoneCount += 1;
    }

    prepareCurrentItem();
    renderStudyView();
  }

  // ---------- View Navigation ----------
  let activeView = 'today';

  function switchView(viewName) {
    activeView = viewName;
    document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));
    const target = document.getElementById(`view-${viewName}`);
    if (target) target.classList.add('active');

    document.querySelectorAll('.nav-tab').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.view === viewName);
    });

    if (viewName === 'today') {
      session.active = false;
      renderTodayView();
    } else if (viewName === 'library') {
      session.active = false;
      renderLibraryView();
    } else if (viewName === 'settings') {
      session.active = false;
      renderSettingsView();
    }

    window.scrollTo({ top: 0, behavior: 'instant' });
  }

  // ---------- Global Display Toggles ----------
  function syncHeaderToggles() {
    document.documentElement.setAttribute('data-theme', state.settings.theme);
    document.getElementById('toggleNiqqudBtn').classList.toggle('active', state.settings.showNiqqud);
    document.getElementById('toggleTranslitBtn').classList.toggle('active', state.settings.showTranslit);
    document.getElementById('themeIcon').textContent = state.settings.theme === 'dark' ? '☀' : '☾';
    document.getElementById('navLibraryCount').textContent = state.words.length;
    updateStreakBadge();
    updateHeardBadges();
  }

  function updateHeardBadges() {
    const count = Array.isArray(state.heardInbox) ? state.heardInbox.length : 0;
    const todayBtn = document.getElementById('openHeardTodayBtn');
    if (todayBtn) {
      todayBtn.textContent = count > 0 ? `+ Capture Word (${count})` : '+ Capture Word';
    }
    const libBtn = document.getElementById('openHeardLibBtn');
    if (libBtn) {
      libBtn.textContent = count > 0 ? `Word Inbox (${count})` : 'Word Inbox';
    }
  }

  function updateStreakBadge() {
    document.getElementById('streakCount').textContent = computeStreak();
  }

  // ---------- Render: Today View ----------
  function renderTodayView() {
    const todayWords = ensureDailyQueue();
    const dueItems = getDueItems();
    const dueReadCount = dueItems.filter(i => i.dir === 'read').length;
    const duePronounceCount = dueItems.filter(i => i.dir === 'pronounce').length;
    const dueWriteCount = dueItems.filter(i => i.dir === 'write').length;
    const goal = state.settings.dailyGoal;
    const cat = state.ui.selectedCategory;

    const doneTodayCount = state.daily.introducedIds.length;
    const unstartedToday = todayWords.filter(w => dirStatus(w.id, 'read') === 'new');
    const needsPronounceToday = todayWords.filter(w => hasPronunciation(w) && dirStatus(w.id, 'pronounce') === 'new');
    const needsWriteToday = todayWords.filter(w => dirStatus(w.id, 'write') === 'new');
    const goalMet = doneTodayCount >= goal && needsPronounceToday.length === 0 && needsWriteToday.length === 0;

    // Hero text
    document.getElementById('todayDateLabel').textContent = formatPrettyDate();
    if (goalMet && dueItems.length === 0) {
      document.getElementById('heroTitle').textContent = `Daily goal complete! ${doneTodayCount} words learned today.`;
      document.getElementById('heroSubtitle').textContent = 'Reading, pronunciation, and Hebrew writing are all caught up. Learn another batch or drill anytime.';
    } else if (goalMet && dueItems.length > 0) {
      document.getElementById('heroTitle').textContent = `${doneTodayCount} new words done · ${dueItems.length} review${dueItems.length === 1 ? '' : 's'} due`;
      document.getElementById('heroSubtitle').textContent = `${dueReadCount} read · ${duePronounceCount} pronounce · ${dueWriteCount} write review${dueItems.length === 1 ? '' : 's'} ready.`;
    } else {
      const rem = Math.max(0, unstartedToday.length);
      document.getElementById('heroTitle').textContent =
        rem > 0
          ? `Ready for today’s ${rem} word${rem === 1 ? '' : 's'}?`
          : needsPronounceToday.length > 0
            ? `${needsPronounceToday.length} word${needsPronounceToday.length === 1 ? '' : 's'} left to pronounce`
            : needsWriteToday.length > 0
              ? `${needsWriteToday.length} word${needsWriteToday.length === 1 ? '' : 's'} left to write in Hebrew`
              : `Ready for your daily Hebrew practice?`;
      document.getElementById('heroSubtitle').textContent =
        dueItems.length > 0
          ? `Read, pronounce, and write in Hebrew — plus ${dueItems.length} due review${dueItems.length === 1 ? '' : 's'} (${dueReadCount} read · ${duePronounceCount} pronounce · ${dueWriteCount} write).`
          : 'Daily 3-skill practice: read Hebrew→English, test pronunciation from unpointed text, then write it in Hebrew.';
    }

    // Ring
    const pct = Math.min(1, doneTodayCount / Math.max(1, goal));
    const circ = 314.16;
    document.getElementById('goalRingFg').style.strokeDashoffset = String(circ * (1 - pct));
    document.getElementById('goalRingNum').textContent = `${doneTodayCount}/${goal}`;
    document.getElementById('goalMiniMeta').textContent =
      dueItems.length > 0
        ? `${dueItems.length} due (${dueReadCount}R · ${duePronounceCount}P · ${dueWriteCount}W)`
        : 'No reviews due';

    // CTA buttons
    const startBtn = document.getElementById('startDailyBtn');
    const learnMoreBtn = document.getElementById('learnMoreBtn');
    const newReadIds = new Set(unstartedToday.map(w => w.id));
    const newPronounceIds = new Set(needsPronounceToday.map(w => w.id));
    const newWriteIds = new Set(needsWriteToday.map(w => w.id));
    const extraDueCount = dueItems.filter(
      it =>
        !(it.dir === 'read' && newReadIds.has(it.id)) &&
        !(it.dir === 'pronounce' && newPronounceIds.has(it.id)) &&
        !(it.dir === 'write' && newWriteIds.has(it.id))
    ).length;
    const totalDailyCards = unstartedToday.length + needsPronounceToday.length + needsWriteToday.length + extraDueCount;

    if (totalDailyCards > 0) {
      startBtn.textContent = `Start Daily Session (${totalDailyCards})`;
    } else {
      startBtn.textContent = 'Practice Today’s Words';
    }

    const pronounceBtn = document.getElementById('startPronounceBtn');
    if (pronounceBtn) {
      const pronounceReadyCount = duePronounceCount + needsPronounceToday.length;
      pronounceBtn.textContent = pronounceReadyCount > 0 ? `🔊 Pronounce (${pronounceReadyCount})` : '🔊 Pronounce';
    }

    const writeBtn = document.getElementById('startWriteBtn');
    if (writeBtn) {
      const writeReadyCount = dueWriteCount + needsWriteToday.length;
      writeBtn.textContent = writeReadyCount > 0 ? `✎ Write Hebrew (${writeReadyCount})` : '✎ Write Hebrew';
    }

    const moreAvailable = filteredWordsByCategory(cat).some(
      w => wordStatus(w.id) === 'new' && !state.daily.introducedIds.includes(w.id)
    );
    learnMoreBtn.classList.toggle('hidden', !(doneTodayCount >= goal && moreAvailable));
    learnMoreBtn.textContent = `+ Learn ${goal} More`;

    // Category Filter Strip
    const filterStrip = document.getElementById('todayCategoryFilter');
    const allCount = state.words.length;
    const cats = allCategories();
    const chips = [
      { id: 'all', label: 'All Collections', count: allCount, color: 'var(--primary)' },
      ...cats.map(c => ({
        id: c.id,
        label: c.label,
        count: state.words.filter(w => w.category === c.id).length,
        color: c.color,
      })),
    ];

    filterStrip.innerHTML = chips.map(ch => `
      <button type="button" class="filter-chip ${cat === ch.id ? 'active' : ''}" data-cat="${escapeHtml(ch.id)}">
        <span class="chip-dot" style="background:${ch.id === cat ? 'currentColor' : ch.color}"></span>
        <span>${escapeHtml(ch.label)}</span>
        <span class="chip-count">${ch.count}</span>
      </button>
    `).join('');

    filterStrip.querySelectorAll('.filter-chip').forEach(btn => {
      btn.addEventListener('click', () => {
        state.ui.selectedCategory = btn.dataset.cat;
        saveState({ isSettings: true });
        renderTodayView();
      });
    });

    // Today's Preview Cards
    const grid = document.getElementById('dailyWordsGrid');
    if (!todayWords.length) {
      grid.innerHTML = `
        <div class="empty-daily-card">
          All words in this collection have been introduced! Switch collections, review due words, or add a new word in the Library.
        </div>
      `;
    } else {
      grid.innerHTML = todayWords.map(w => {
        const rSt = dirStatus(w.id, 'read');
        const pSt = hasPronunciation(w) ? dirStatus(w.id, 'pronounce') : null;
        const wSt = dirStatus(w.id, 'write');
        const readDone = rSt !== 'new';
        const pronounceDone = !pSt || pSt !== 'new';
        const writeDone = wSt !== 'new';
        const allDone = readDone && pronounceDone && writeDone;
        const st = wordStatus(w.id);
        const badgeText = allDone
          ? 'All 3 Done'
          : (readDone && !pronounceDone)
            ? 'Needs pronounce'
            : (readDone && !writeDone)
              ? 'Needs write'
              : st === 'new' ? 'New' : st;
        const badgeCls = allDone ? 'status-done' : readDone ? 'status-learning' : `status-${st}`;
        return `
          <div class="daily-word-card ${allDone ? 'is-done' : ''}" data-id="${escapeHtml(w.id)}" role="button" tabindex="0">
            <div class="daily-card-top">
              <span class="cat-pill ${catPillClass(w.category)}">${escapeHtml(w.source || w.category)}</span>
              <span class="status-badge ${badgeCls}">${escapeHtml(badgeText)}</span>
            </div>
            <div class="daily-card-he" dir="rtl">${escapeHtml(displayHe(w.hebrew))}</div>
            ${state.settings.showTranslit && w.transliteration ? `<div class="daily-card-translit">${escapeHtml(w.transliteration)}</div>` : ''}
            <div class="daily-card-dirs">
              <span class="dir-pill st-${rSt}">${readDone ? '✓' : '○'} Read</span>
              ${pSt ? `<span class="dir-pill st-${pSt}">${pronounceDone ? '✓' : '○'} Say</span>` : ''}
              <span class="dir-pill st-${wSt}">${writeDone ? '✓' : '○'} Write</span>
            </div>
            <div class="daily-card-en ${readDone ? '' : 'hidden-hint'}">
              ${readDone ? escapeHtml(w.english) : 'Click to study'}
            </div>
          </div>
        `;
      }).join('');

      grid.querySelectorAll('.daily-word-card').forEach(card => {
        const openCard = () => {
          const id = card.dataset.id;
          const orderedWords = [wordById(id), ...todayWords.filter(w => w.id !== id)].filter(Boolean);
          const customItems = buildDualItemsForWords(orderedWords, 'review').map(it => ({
            ...it,
            kind: dirStatus(it.id, it.dir) === 'new' ? 'new' : 'review',
          }));
          startSession({ mode: 'daily', customItems });
        };
        card.addEventListener('click', openCard);
        card.addEventListener('keydown', e => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            openCard();
          }
        });
      });
    }

    document.getElementById('todayQueueSubtitle').textContent =
      cat === 'all'
        ? `Balanced across your collections (${todayWords.length} queued)`
        : `Filtered to ${cat} (${todayWords.length} queued)`;

    // Stats Row
    const learnedCount = state.words.filter(w => wordStatus(w.id) !== 'new').length;
    const pronouncedCount = state.words.filter(w => dirStatus(w.id, 'pronounce') !== 'new').length;
    const writtenCount = state.words.filter(w => dirStatus(w.id, 'write') !== 'new').length;
    const masteredCount = state.words.filter(w => wordStatus(w.id) === 'mastered').length;
    const allDueRead = state.words.filter(w => isDue(w.id, 'read')).length;
    const allDuePronounce = state.words.filter(w => isDue(w.id, 'pronounce')).length;
    const allDueWrite = state.words.filter(w => isDue(w.id, 'write')).length;
    const totalDueAll = allDueRead + allDuePronounce + allDueWrite;
    const streak = computeStreak();

    document.getElementById('statLearned').textContent = learnedCount;
    document.getElementById('statLearnedFoot').textContent = `${pronouncedCount} pronounced · ${writtenCount} written · of ${state.words.length}`;
    document.getElementById('statMastered').textContent = masteredCount;
    document.getElementById('statDue').textContent = totalDueAll;
    document.getElementById('statDueFoot').textContent = totalDueAll
      ? `${allDueRead} read · ${allDuePronounce} say · ${allDueWrite} write`
      : 'all caught up';
    document.getElementById('statStreakFoot').textContent =
      streak > 0 ? `${streak}-day streak active` : 'Start your streak today';

    // 14-day heatmap
    const hm = document.getElementById('activityHeatmap');
    let hmHtml = '';
    for (let i = -13; i <= 0; i++) {
      const k = todayKey(i);
      const rev = state.activity[k]?.reviews || 0;
      const lvl = rev === 0 ? '' : rev < 3 ? 'lvl-1' : rev < 8 ? 'lvl-2' : 'lvl-3';
      const isToday = i === 0 ? 'is-today' : '';
      hmHtml += `<div class="heat-cell ${lvl} ${isToday}" title="${k}: ${rev} review${rev === 1 ? '' : 's'}"></div>`;
    }
    hm.innerHTML = hmHtml;

    // Category Progress Grid
    const cpGrid = document.getElementById('categoryProgressGrid');
    cpGrid.innerHTML = allCategories().map(c => {
      const list = state.words.filter(w => w.category === c.id);
      const total = list.length || 1;
      const mastered = list.filter(w => wordStatus(w.id) === 'mastered').length;
      const learning = list.filter(w => {
        const s = wordStatus(w.id);
        return s === 'learning' || s === 'due';
      }).length;
      const dueC = list.filter(w => isDue(w.id)).length;
      const mPct = (mastered / total) * 100;
      const lPct = (learning / total) * 100;
      return `
        <div class="cat-prog-card" data-cat="${escapeHtml(c.id)}" role="button" tabindex="0">
          <div class="cat-prog-top">
            <div class="cat-prog-title">
              <span class="cat-prog-en">${escapeHtml(c.label)}</span>
              <span class="cat-prog-he" dir="rtl">${escapeHtml(c.he)}</span>
            </div>
            <span class="cat-prog-num">${mastered + learning}/${list.length}</span>
          </div>
          <div class="prog-track">
            <div class="prog-fill-mastered" style="width:${mPct}%"></div>
            <div class="prog-fill-learning" style="width:${lPct}%"></div>
          </div>
          <div class="cat-prog-foot">
            <span>${mastered} mastered · ${learning} learning</span>
            <span>${dueC ? `${dueC} due` : `${list.length - mastered - learning} new`}</span>
          </div>
        </div>
      `;
    }).join('');

    cpGrid.querySelectorAll('.cat-prog-card').forEach(el => {
      el.addEventListener('click', () => {
        state.ui.selectedCategory = el.dataset.cat;
        saveState({ isSettings: true });
        renderTodayView();
        window.scrollTo({ top: 0, behavior: 'smooth' });
      });
    });
  }

  // ---------- Render: Study View ----------
  function renderStudyView() {
    const stage = document.getElementById('studyStage');
    const fill = document.getElementById('studyProgressFill');
    const text = document.getElementById('studyProgressText');
    const shortcuts = document.getElementById('studyShortcuts');

    const item = currentSessionItem();
    const curMode = activeCardMode(item);
    document.querySelectorAll('.mode-btn').forEach(b => {
      b.classList.toggle('active', b.dataset.mode === curMode);
    });

    if (!item) {
      // Session Complete!
      fill.style.width = '100%';
      text.textContent = `${session.completedCount} / ${session.initialTotal}`;
      shortcuts.classList.add('hidden');
      const accuracy = session.ratedCount ? Math.round((session.correctCount / session.ratedCount) * 100) : 100;
      const moreNew = filteredWordsByCategory(state.ui.selectedCategory).some(
        w => wordStatus(w.id) === 'new' && !state.daily.introducedIds.includes(w.id)
      );
      stage.innerHTML = `
        <div class="complete-card">
          <div class="complete-badge" dir="rtl">כָּל הַכָּבוֹד!</div>
          <h2 class="complete-title">Session Complete</h2>
          <p class="complete-sub">
            You’ve learned <strong>${state.daily.introducedIds.length}</strong> new word${state.daily.introducedIds.length === 1 ? '' : 's'} today
            and kept your <strong>${computeStreak()}-day streak</strong> alive.
          </p>
          <div class="complete-stats">
            <div>
              <div class="complete-stat-val">${session.completedCount}</div>
              <div class="complete-stat-lbl">Completed</div>
            </div>
            <div>
              <div class="complete-stat-val">${accuracy}%</div>
              <div class="complete-stat-lbl">Recall</div>
            </div>
            <div>
              <div class="complete-stat-val">${state.daily.introducedIds.length}/${state.settings.dailyGoal}</div>
              <div class="complete-stat-lbl">Daily Goal</div>
            </div>
          </div>
          <div class="complete-actions">
            ${moreNew ? `<button class="btn btn-primary btn-lg" id="compMoreBtn" type="button">+ Learn ${state.settings.dailyGoal} More</button>` : ''}
            <button class="btn btn-secondary btn-lg" id="compPronounceBtn" type="button">🔊 Pronounce Today’s Words</button>
            <button class="btn btn-secondary btn-lg" id="compWriteBtn" type="button">✎ Write Today’s Words</button>
            <button class="btn btn-secondary btn-lg" id="compQuizBtn" type="button">Quiz Today’s Words</button>
            <button class="btn btn-ghost btn-lg" id="compHomeBtn" type="button">Back to Today</button>
          </div>
        </div>
      `;
      document.getElementById('compHomeBtn').addEventListener('click', () => switchView('today'));
      document.getElementById('compPronounceBtn').addEventListener('click', () => {
        const words = ensureDailyQueue().filter(hasPronunciation);
        if (!words.length) {
          showToast('No words with transliteration in today’s queue.');
          return;
        }
        startSession({
          mode: 'pronounce',
          customItems: words.map(w => ({ id: w.id, kind: 'review', cardMode: 'pronounce', dir: 'pronounce' })),
        });
      });
      document.getElementById('compWriteBtn').addEventListener('click', () => {
        const words = ensureDailyQueue();
        startSession({
          mode: 'write',
          customItems: words.map(w => ({ id: w.id, kind: 'review', cardMode: 'write', dir: 'write' })),
        });
      });
      document.getElementById('compQuizBtn').addEventListener('click', () => {
        const words = ensureDailyQueue();
        startSession({
          mode: 'quiz',
          customItems: words.map(w => ({ id: w.id, kind: 'review' })),
        });
      });
      const moreBtn = document.getElementById('compMoreBtn');
      if (moreBtn) moreBtn.addEventListener('click', () => startSession({ mode: 'daily', extraNew: true }));
      return;
    }

    shortcuts.classList.remove('hidden');
    const pct = (session.completedCount / Math.max(1, session.initialTotal)) * 100;
    fill.style.width = `${Math.min(100, pct)}%`;
    text.textContent = `${Math.min(session.completedCount + 1, session.initialTotal)} / ${session.initialTotal}`;

    const word = wordById(item.id);
    if (!word) {
      session.queue.shift();
      prepareCurrentItem();
      renderStudyView();
      return;
    }

    if (curMode === 'quiz') {
      renderQuizCard(stage, word, item);
      shortcuts.innerHTML = `
        <span><kbd>1</kbd>–<kbd>4</kbd> Choose</span>
        <span><kbd>Enter</kbd> Next</span>
        <span><kbd>N</kbd> Niqqud</span>
        <span><kbd>T</kbd> Translit</span>
      `;
    } else if (curMode === 'pronounce') {
      renderPronounceCard(stage, word, item);
      shortcuts.innerHTML = `
        <span><kbd>Enter</kbd> Check / Next</span>
        <span><kbd>S</kbd> Listen</span>
        <span><kbd>2</kbd>–<kbd>4</kbd> Rate</span>
      `;
    } else if (curMode === 'write') {
      renderWriteCard(stage, word, item);
      shortcuts.innerHTML = `
        <span><kbd>Enter</kbd> Check / Next</span>
        <span><kbd>S</kbd> Listen</span>
        <span><kbd>N</kbd> Niqqud</span>
        <span><kbd>T</kbd> Translit</span>
      `;
    } else {
      renderFlashcard(stage, word, item);
      shortcuts.innerHTML = `
        <span><kbd>Space</kbd> Flip</span>
        <span><kbd>1</kbd>–<kbd>4</kbd> Rate</span>
        <span><kbd>S</kbd> Listen</span>
        <span><kbd>H</kbd> Root hint</span>
        <span><kbd>N</kbd> Niqqud</span>
        <span><kbd>T</kbd> Translit</span>
      `;
    }
  }

  function renderFlashcard(stage, word, item) {
    const isEnToHe = session.fcDir === 'en-he';
    const dir = isEnToHe ? 'write' : 'read';
    const srs = getSrs(word.id, dir);
    const kindLabel = item.kind === 'requeue' ? 'Retry' : item.kind === 'new' ? 'New' : 'Review';
    const kindCls = item.kind === 'requeue' ? 'status-due' : item.kind === 'new' ? 'status-new' : 'status-learning';

    const showBack = session.flipped;

    stage.innerHTML = `
      <div class="flashcard" id="activeFlashcard" role="button" tabindex="0" aria-label="Flashcard">
        <div class="fc-meta">
          <div class="fc-meta-left">
            <span class="cat-pill ${catPillClass(word.category)}">${escapeHtml(word.category)}</span>
            ${word.source ? `<span class="fc-source">${escapeHtml(word.source)}</span>` : ''}
          </div>
          <div class="fc-meta-left">
            <span class="fc-dir-chip">${isEnToHe ? 'EN → HE' : 'HE → EN'}</span>
            <span class="fc-queue-tag ${kindCls}">${kindLabel}</span>
          </div>
        </div>

        <div class="fc-center">
          ${isEnToHe ? `
            <div class="fc-front-en">${escapeHtml(word.english)}</div>
            ${word.pos ? `<div class="fc-badges"><span class="info-chip">${escapeHtml(word.pos)}</span></div>` : ''}
            ${!showBack ? `
              <div class="fc-hints">
                ${word.root ? `<button type="button" class="hint-btn" id="hintRootBtn">${session.showRootHint ? `שֹׁרֶשׁ: ${escapeHtml(word.root)}` : 'Show Root (שֹׁרֶשׁ)'}</button>` : ''}
                ${word.exampleEn ? `<button type="button" class="hint-btn" id="hintContextBtn">${session.showContextHint ? 'Hide Context' : 'Show Example Hint'}</button>` : ''}
              </div>
              ${session.showContextHint && word.exampleEn ? `<div class="hint-reveal-box">${escapeHtml(word.exampleEn)}</div>` : ''}
            ` : `
              <hr class="fc-divider" />
              <div class="speak-row">
                <div class="fc-back-he" dir="rtl">${escapeHtml(displayHe(word.hebrew))}</div>
                ${renderSpeakButton(word.hebrew, { small: true })}
              </div>
              ${word.transliteration ? `<div class="fc-translit">${escapeHtml(word.transliteration)}</div>` : ''}
              <div class="fc-badges">
                ${word.root ? `<span class="info-chip">Root: <strong dir="rtl">${escapeHtml(word.root)}</strong></span>` : ''}
                ${word.pos ? `<span class="info-chip">${escapeHtml(word.pos)}</span>` : ''}
              </div>
              ${word.exampleHe ? `
                <div class="fc-example">
                  <div class="fc-ex-he" dir="rtl">${escapeHtml(displayHe(word.exampleHe))}</div>
                  ${word.exampleEn ? `<div class="fc-ex-en">${escapeHtml(word.exampleEn)}</div>` : ''}
                </div>
              ` : ''}
              ${word.note ? `<div class="fc-note"><strong>Note:</strong> ${escapeHtml(word.note)}</div>` : ''}
            `}
          ` : `
            <div class="fc-hebrew" dir="rtl">${escapeHtml(displayHe(word.hebrew))}</div>
            ${(state.settings.showTranslit || showBack) && word.transliteration
              ? `<div class="fc-translit">${escapeHtml(word.transliteration)}</div>`
              : ''}

            ${!showBack ? `
              <div class="fc-hints">
                ${word.root ? `<button type="button" class="hint-btn" id="hintRootBtn">${session.showRootHint ? `שֹׁרֶשׁ: ${escapeHtml(word.root)}` : 'Show Root (שֹׁרֶשׁ)'}</button>` : ''}
                ${word.exampleHe ? `<button type="button" class="hint-btn" id="hintContextBtn">${session.showContextHint ? 'Hide Context' : 'Show Example Hint'}</button>` : ''}
              </div>
              ${session.showContextHint && word.exampleHe ? `<div class="hint-reveal-box" dir="rtl">${escapeHtml(displayHe(word.exampleHe))}</div>` : ''}
            ` : `
              <hr class="fc-divider" />
              <div class="speak-row">
                <div class="fc-meaning">${escapeHtml(word.english)}</div>
                ${renderSpeakButton(word.hebrew, { small: true })}
              </div>
              <div class="fc-badges">
                ${word.root ? `<span class="info-chip">Root: <strong dir="rtl">${escapeHtml(word.root)}</strong></span>` : ''}
                ${word.pos ? `<span class="info-chip">${escapeHtml(word.pos)}</span>` : ''}
              </div>
              ${word.exampleHe ? `
                <div class="fc-example">
                  <div class="fc-ex-he" dir="rtl">${escapeHtml(displayHe(word.exampleHe))}</div>
                  ${word.exampleEn ? `<div class="fc-ex-en">${escapeHtml(word.exampleEn)}</div>` : ''}
                </div>
              ` : ''}
              ${word.note ? `<div class="fc-note"><strong>Note:</strong> ${escapeHtml(word.note)}</div>` : ''}
            `}
          `}
        </div>

        <div class="fc-flip-prompt">
          ${showBack ? 'How well did you recall this?' : 'Tap card or press Space to reveal answer'}
        </div>
      </div>

      ${!showBack ? `
        <div class="reveal-bar">
          <button type="button" class="btn btn-primary" id="revealAnswerBtn">Show Answer</button>
        </div>
      ` : `
        <div class="rating-bar">
          <button type="button" class="rate-btn rate-again" data-rate="1">
            <span class="rate-label">Again</span>
            <span class="rate-int">${formatIntervalPreview(srs, 1)}</span>
          </button>
          <button type="button" class="rate-btn rate-hard" data-rate="2">
            <span class="rate-label">Hard</span>
            <span class="rate-int">${formatIntervalPreview(srs, 2)}</span>
          </button>
          <button type="button" class="rate-btn rate-good" data-rate="3">
            <span class="rate-label">Good</span>
            <span class="rate-int">${formatIntervalPreview(srs, 3)}</span>
          </button>
          <button type="button" class="rate-btn rate-easy" data-rate="4">
            <span class="rate-label">Easy</span>
            <span class="rate-int">${formatIntervalPreview(srs, 4)}</span>
          </button>
        </div>
      `}
    `;

    bindSpeakButtons(stage);
    const cardEl = document.getElementById('activeFlashcard');
    cardEl.addEventListener('click', e => {
      if (e.target.closest('.hint-btn') || e.target.closest('.speak-btn')) return;
      if (!session.flipped) {
        session.flipped = true;
        renderStudyView();
      }
    });

    const revealBtn = document.getElementById('revealAnswerBtn');
    if (revealBtn) {
      revealBtn.addEventListener('click', () => {
        session.flipped = true;
        renderStudyView();
      });
    }

    const rootBtn = document.getElementById('hintRootBtn');
    if (rootBtn) {
      rootBtn.addEventListener('click', e => {
        e.stopPropagation();
        session.showRootHint = !session.showRootHint;
        renderStudyView();
      });
    }

    const ctxBtn = document.getElementById('hintContextBtn');
    if (ctxBtn) {
      ctxBtn.addEventListener('click', e => {
        e.stopPropagation();
        session.showContextHint = !session.showContextHint;
        renderStudyView();
      });
    }

    stage.querySelectorAll('.rate-btn').forEach(btn => {
      btn.addEventListener('click', () => handleRateCard(Number(btn.dataset.rate)));
    });
  }

  function renderWriteCard(stage, word, item) {
    const ws = session.writeState || {
      input: '',
      checked: false,
      result: null,
      letterHints: 0,
      showRoot: false,
      revealedBlank: false,
    };
    session.writeState = ws;

    const srsWrite = getSrs(word.id, 'write');
    const kindLabel = item.kind === 'requeue' ? 'Retry' : item.kind === 'new' ? 'New' : 'Review';
    const kindCls = item.kind === 'requeue' ? 'status-due' : item.kind === 'new' ? 'status-new' : 'status-learning';

    const matcher = window.HebrewMatch;
    const hintObj = ws.letterHints > 0 && matcher ? matcher.buildLetterHint(word, ws.letterHints) : null;
    const totalLetters = matcher ? matcher.buildLetterHint(word, 0).total : stripNiqqud(word.hebrew).length;
    const canRevealMore = ws.letterHints < totalLetters;

    let diffHtml = '';
    if (ws.checked && ws.result && !ws.revealedBlank && ws.result.verdict !== 'exact' && ws.result.diff && ws.result.diff.length) {
      diffHtml = `
        <div class="write-diff-wrap">
          <div class="write-diff-label">Your spelling check</div>
          <div class="write-diff-strip" dir="rtl">
            ${ws.result.diff.map(op => {
              if (op.status === 'ok') return `<span class="diff-ch ok">${escapeHtml(op.char)}</span>`;
              if (op.status === 'wrong') return `<span class="diff-ch wrong" title="Typed ${escapeHtml(op.char)}, expected ${escapeHtml(op.expected || '')}">${escapeHtml(op.char)}</span><span class="diff-ch missing">${escapeHtml(op.expected || '')}</span>`;
              if (op.status === 'missing') return `<span class="diff-ch missing" title="Missing letter">${escapeHtml(op.char)}</span>`;
              return `<span class="diff-ch extra" title="Extra letter">${escapeHtml(op.char)}</span>`;
            }).join('')}
          </div>
        </div>
      `;
    }

    const res = ws.result;
    const suggested = suggestedWriteRating(ws);
    const badgeCls = !res ? '' : res.verdict === 'exact' || res.verdict === 'ktiv' ? 'ok' : res.verdict === 'sofit' ? 'warn' : 'err';

    stage.innerHTML = `
      <div class="write-card">
        <div class="fc-meta">
          <div class="fc-meta-left">
            <span class="cat-pill ${catPillClass(word.category)}">${escapeHtml(word.category)}</span>
            ${word.source ? `<span class="fc-source">${escapeHtml(word.source)}</span>` : ''}
          </div>
          <div class="fc-meta-left">
            <span class="fc-dir-chip">EN → HE · Write</span>
            <span class="fc-queue-tag ${kindCls}">${kindLabel}</span>
          </div>
        </div>

        <div class="write-prompt-box">
          <div class="quiz-dir-label">Write in Hebrew</div>
          <div class="write-prompt-en">${escapeHtml(word.english)}</div>
          <div class="fc-badges" style="margin-top:8px">
            ${word.pos ? `<span class="info-chip">${escapeHtml(word.pos)}</span>` : ''}
            ${state.settings.showTranslit && word.transliteration ? `<span class="info-chip">${escapeHtml(word.transliteration)}</span>` : ''}
          </div>

          ${!ws.checked ? `
            <div class="fc-hints">
              ${word.root ? `<button type="button" class="hint-btn" id="writeRootHintBtn">${ws.showRoot ? `שֹׁרֶשׁ: ${escapeHtml(word.root)}` : 'Root hint (שֹׁרֶשׁ)'}</button>` : ''}
              <button type="button" class="hint-btn" id="writeLetterHintBtn" ${canRevealMore ? '' : 'disabled'}>
                ${ws.letterHints === 0 ? 'Reveal 1st letter' : canRevealMore ? `Next letter (${ws.letterHints}/${totalLetters})` : 'All letters shown'}
              </button>
            </div>
            ${hintObj ? `<div class="write-letter-mask" dir="rtl">${escapeHtml(hintObj.display)}</div>` : ''}
          ` : ''}
        </div>

        ${!ws.checked ? `
          <form id="writeAnswerForm" class="write-form" autocomplete="off">
            <input
              type="text"
              id="writeHebrewInput"
              class="write-he-input"
              dir="rtl"
              lang="he"
              inputmode="text"
              enterkeyhint="done"
              autocomplete="off"
              autocorrect="off"
              autocapitalize="off"
              spellcheck="false"
              placeholder="הקלד בעברית…"
              value="${escapeHtml(ws.input)}"
            />
            <div class="write-actions">
              <button type="submit" class="btn btn-primary btn-lg" id="writeCheckBtn">Check Answer</button>
              <button type="button" class="btn btn-ghost" id="writeRevealBtn">Reveal Answer</button>
            </div>
          </form>
        ` : `
          <div class="write-result-box">
            <span class="quiz-result-badge ${badgeCls}">${escapeHtml(res.feedback)}</span>
            ${diffHtml}
            <div class="speak-row">
              <div class="write-answer-he" dir="rtl">${escapeHtml(displayHe(word.hebrew))}</div>
              ${renderSpeakButton(word.hebrew, { small: true })}
            </div>
            ${word.transliteration ? `<div class="fc-translit">${escapeHtml(word.transliteration)}</div>` : ''}
            <div class="fc-badges">
              ${word.root ? `<span class="info-chip">Root: <strong dir="rtl">${escapeHtml(word.root)}</strong></span>` : ''}
              ${word.pos ? `<span class="info-chip">${escapeHtml(word.pos)}</span>` : ''}
            </div>
            ${word.exampleHe ? `
              <div class="fc-example">
                <div class="fc-ex-he" dir="rtl">${escapeHtml(displayHe(word.exampleHe))}</div>
                ${word.exampleEn ? `<div class="fc-ex-en">${escapeHtml(word.exampleEn)}</div>` : ''}
              </div>
            ` : ''}
            ${word.note ? `<div class="fc-note"><strong>Note:</strong> ${escapeHtml(word.note)}</div>` : ''}
          </div>
        `}
      </div>

      ${ws.checked ? (
        res.isCorrect ? `
          <div class="write-rate-bar">
            <button type="button" class="rate-btn rate-hard ${suggested === 2 ? 'is-suggested' : ''}" data-write-rate="2">
              <span class="rate-label">Hard</span>
              <span class="rate-int">${formatIntervalPreview(srsWrite, 2)}</span>
            </button>
            <button type="button" class="rate-btn rate-good ${suggested === 3 ? 'is-suggested' : ''}" data-write-rate="3">
              <span class="rate-label">Good</span>
              <span class="rate-int">${formatIntervalPreview(srsWrite, 3)}</span>
            </button>
            <button type="button" class="rate-btn rate-easy ${suggested === 4 ? 'is-suggested' : ''}" data-write-rate="4">
              <span class="rate-label">Easy</span>
              <span class="rate-int">${formatIntervalPreview(srsWrite, 4)}</span>
            </button>
          </div>
        ` : `
          <div class="write-next-bar">
            <button type="button" class="btn btn-primary btn-lg" id="writeRequeueBtn">Re-queue &amp; Next →</button>
            ${!ws.revealedBlank ? `<button type="button" class="btn btn-ghost" id="writeOverrideBtn">Override: Mark Good</button>` : ''}
          </div>
        `
      ) : ''}
    `;

    bindSpeakButtons(stage);
    if (!ws.checked) {
      const inp = document.getElementById('writeHebrewInput');
      if (inp) {
        inp.addEventListener('input', e => {
          ws.input = e.target.value;
        });
        setTimeout(() => inp.focus(), 30);
      }

      const form = document.getElementById('writeAnswerForm');
      if (form) {
        form.addEventListener('submit', e => {
          e.preventDefault();
          handleWriteSubmit(inp ? inp.value : ws.input);
        });
      }

      const revealBtn = document.getElementById('writeRevealBtn');
      if (revealBtn) {
        revealBtn.addEventListener('click', () => handleWriteSubmit(inp ? inp.value : ws.input, { reveal: true }));
      }

      const rootBtn = document.getElementById('writeRootHintBtn');
      if (rootBtn) {
        rootBtn.addEventListener('click', () => {
          ws.showRoot = !ws.showRoot;
          renderStudyView();
        });
      }

      const letterBtn = document.getElementById('writeLetterHintBtn');
      if (letterBtn) {
        letterBtn.addEventListener('click', () => {
          if (ws.letterHints < totalLetters) {
            ws.letterHints += 1;
            renderStudyView();
          }
        });
      }
    } else {
      stage.querySelectorAll('[data-write-rate]').forEach(btn => {
        btn.addEventListener('click', () => handleWriteConfirm(Number(btn.dataset.writeRate)));
      });
      const requeueBtn = document.getElementById('writeRequeueBtn');
      if (requeueBtn) requeueBtn.addEventListener('click', () => handleWriteConfirm(1));
      const overrideBtn = document.getElementById('writeOverrideBtn');
      if (overrideBtn) overrideBtn.addEventListener('click', () => handleWriteConfirm(3));
    }
  }

  function renderPronounceCard(stage, word, item) {
    const ps = session.pronounceState || {
      input: '',
      checked: false,
      result: null,
      letterHints: 0,
      showVowels: false,
      showMeaning: false,
      revealedBlank: false,
    };
    session.pronounceState = ps;

    const srsPron = getSrs(word.id, 'pronounce');
    const kindLabel = item.kind === 'requeue' ? 'Retry' : item.kind === 'new' ? 'New' : 'Review';
    const kindCls = item.kind === 'requeue' ? 'status-due' : item.kind === 'new' ? 'status-new' : 'status-learning';

    const pm = window.PronounceMatch;
    const unpointed = unpointedHebrewPrompt(word);
    const hasTranslit = hasPronunciation(word);
    const hintObj = ps.letterHints > 0 && pm && hasTranslit ? pm.buildPronounceHint(word, ps.letterHints) : null;
    const totalLetters = pm && hasTranslit ? pm.buildPronounceHint(word, 0).total : (word.transliteration || '').length;
    const canRevealMore = ps.letterHints < totalLetters;
    const vowelHint = pm && hasTranslit ? pm.buildVowelHint(word) : '';

    let diffHtml = '';
    if (ps.checked && ps.result && !ps.revealedBlank && !ps.result.isCorrect && ps.result.diff && ps.result.diff.length) {
      diffHtml = `
        <div class="write-diff-wrap">
          <div class="write-diff-label">Your pronunciation check</div>
          <div class="write-diff-strip is-ltr" dir="ltr">
            ${ps.result.diff.map(op => {
              if (op.status === 'ok') return `<span class="diff-ch ok">${escapeHtml(op.char)}</span>`;
              if (op.status === 'wrong') return `<span class="diff-ch wrong" title="Typed ${escapeHtml(op.char)}, expected ${escapeHtml(op.expected || '')}">${escapeHtml(op.char)}</span><span class="diff-ch missing">${escapeHtml(op.expected || '')}</span>`;
              if (op.status === 'missing') return `<span class="diff-ch missing" title="Missing sound">${escapeHtml(op.char)}</span>`;
              return `<span class="diff-ch extra" title="Extra letter">${escapeHtml(op.char)}</span>`;
            }).join('')}
          </div>
        </div>
      `;
    }

    const res = ps.result;
    const suggested = suggestedPronounceRating(ps);
    const badgeCls = !res ? '' : res.isCorrect ? 'ok' : 'err';

    stage.innerHTML = `
      <div class="write-card">
        <div class="fc-meta">
          <div class="fc-meta-left">
            <span class="cat-pill ${catPillClass(word.category)}">${escapeHtml(word.category)}</span>
            ${word.source ? `<span class="fc-source">${escapeHtml(word.source)}</span>` : ''}
          </div>
          <div class="fc-meta-left">
            <span class="fc-dir-chip">HE → Sound · Pronounce</span>
            <span class="fc-queue-tag ${kindCls}">${kindLabel}</span>
          </div>
        </div>

        <div class="write-prompt-box">
          <div class="quiz-dir-label">How do you pronounce this?</div>
          <div class="pronounce-prompt-he" dir="rtl">${escapeHtml(unpointed)}</div>
          <div class="pronounce-meaning-cue">${escapeHtml(word.english)}</div>
          <div class="fc-badges" style="margin-top:8px">
            ${word.pos ? `<span class="info-chip">${escapeHtml(word.pos)}</span>` : ''}
            ${word.root ? `<span class="info-chip">שֹׁרֶשׁ: <strong dir="rtl">${escapeHtml(word.root)}</strong></span>` : ''}
          </div>

          ${!ps.checked && hasTranslit ? `
            <div class="fc-hints">
              ${vowelHint ? `<button type="button" class="hint-btn" id="pronVowelHintBtn">${ps.showVowels ? `Vowels: ${escapeHtml(vowelHint)}` : 'Vowel pattern hint'}</button>` : ''}
              <button type="button" class="hint-btn" id="pronLetterHintBtn" ${canRevealMore ? '' : 'disabled'}>
                ${ps.letterHints === 0 ? 'Reveal 1st letter' : canRevealMore ? `Next letter (${ps.letterHints}/${totalLetters})` : 'All letters shown'}
              </button>
            </div>
            ${hintObj ? `<div class="pronounce-letter-mask" dir="ltr">${escapeHtml(hintObj.display)}</div>` : ''}
          ` : ''}
        </div>

        ${!hasTranslit ? `
          <div class="write-result-box">
            <p class="setting-desc">This custom word doesn’t have a transliteration yet. Add one in Library → Edit to test pronunciation.</p>
            <button type="button" class="btn btn-secondary" id="pronSkipBtn">Skip Word →</button>
          </div>
        ` : !ps.checked ? `
          <form id="pronounceAnswerForm" class="write-form" autocomplete="off">
            <input
              type="text"
              id="pronounceInput"
              class="pronounce-input"
              dir="ltr"
              inputmode="text"
              enterkeyhint="done"
              autocomplete="off"
              autocorrect="off"
              autocapitalize="off"
              spellcheck="false"
              placeholder="Type pronunciation (e.g. muchlat)…"
              value="${escapeHtml(ps.input)}"
            />
            <div class="write-actions">
              <button type="submit" class="btn btn-primary btn-lg" id="pronounceCheckBtn">Check Pronunciation</button>
              <button type="button" class="btn btn-ghost" id="pronounceRevealBtn">Reveal Answer</button>
            </div>
          </form>
        ` : `
          <div class="write-result-box">
            <span class="quiz-result-badge ${badgeCls}">${escapeHtml(res.feedback)}</span>
            ${diffHtml}
            <div class="speak-row">
              <div class="write-answer-he" dir="rtl">${escapeHtml(word.hebrew)}</div>
              ${renderSpeakButton(word.hebrew, { label: 'Listen' })}
            </div>
            <div class="fc-translit">${escapeHtml(word.transliteration)}</div>
            ${word.exampleHe ? `
              <div class="fc-example">
                <div class="fc-ex-he" dir="rtl">${escapeHtml(word.exampleHe)}</div>
                ${word.exampleEn ? `<div class="fc-ex-en">${escapeHtml(word.exampleEn)}</div>` : ''}
              </div>
            ` : ''}
            ${word.note ? `<div class="fc-note"><strong>Note:</strong> ${escapeHtml(word.note)}</div>` : ''}
          </div>
        `}
      </div>

      ${ps.checked && hasTranslit ? (
        res.isCorrect ? `
          <div class="write-rate-bar">
            <button type="button" class="rate-btn rate-hard ${suggested === 2 ? 'is-suggested' : ''}" data-pron-rate="2">
              <span class="rate-label">Hard</span>
              <span class="rate-int">${formatIntervalPreview(srsPron, 2)}</span>
            </button>
            <button type="button" class="rate-btn rate-good ${suggested === 3 ? 'is-suggested' : ''}" data-pron-rate="3">
              <span class="rate-label">Good</span>
              <span class="rate-int">${formatIntervalPreview(srsPron, 3)}</span>
            </button>
            <button type="button" class="rate-btn rate-easy ${suggested === 4 ? 'is-suggested' : ''}" data-pron-rate="4">
              <span class="rate-label">Easy</span>
              <span class="rate-int">${formatIntervalPreview(srsPron, 4)}</span>
            </button>
          </div>
        ` : `
          <div class="write-next-bar">
            <button type="button" class="btn btn-primary btn-lg" id="pronRequeueBtn">Re-queue &amp; Next →</button>
            ${!ps.revealedBlank ? `<button type="button" class="btn btn-ghost" id="pronOverrideBtn">Override: Mark Good</button>` : ''}
          </div>
        `
      ) : ''}
    `;

    bindSpeakButtons(stage);

    if (!hasTranslit) {
      const skipBtn = document.getElementById('pronSkipBtn');
      if (skipBtn) {
        skipBtn.addEventListener('click', () => {
          session.queue.shift();
          session.completedCount += 1;
          prepareCurrentItem();
          renderStudyView();
        });
      }
      return;
    }

    if (!ps.checked) {
      const inp = document.getElementById('pronounceInput');
      if (inp) {
        inp.addEventListener('input', e => {
          ps.input = e.target.value;
        });
        setTimeout(() => inp.focus(), 30);
      }

      const form = document.getElementById('pronounceAnswerForm');
      if (form) {
        form.addEventListener('submit', e => {
          e.preventDefault();
          handlePronounceSubmit(inp ? inp.value : ps.input);
        });
      }

      const revealBtn = document.getElementById('pronounceRevealBtn');
      if (revealBtn) {
        revealBtn.addEventListener('click', () => handlePronounceSubmit(inp ? inp.value : ps.input, { reveal: true }));
      }

      const vowelBtn = document.getElementById('pronVowelHintBtn');
      if (vowelBtn) {
        vowelBtn.addEventListener('click', () => {
          ps.showVowels = !ps.showVowels;
          renderStudyView();
        });
      }

      const letterBtn = document.getElementById('pronLetterHintBtn');
      if (letterBtn) {
        letterBtn.addEventListener('click', () => {
          if (ps.letterHints < totalLetters) {
            ps.letterHints += 1;
            renderStudyView();
          }
        });
      }
    } else {
      stage.querySelectorAll('[data-pron-rate]').forEach(btn => {
        btn.addEventListener('click', () => handlePronounceConfirm(Number(btn.dataset.pronRate)));
      });
      const requeueBtn = document.getElementById('pronRequeueBtn');
      if (requeueBtn) requeueBtn.addEventListener('click', () => handlePronounceConfirm(1));
      const overrideBtn = document.getElementById('pronOverrideBtn');
      if (overrideBtn) overrideBtn.addEventListener('click', () => handlePronounceConfirm(3));
    }
  }

  function renderQuizCard(stage, word, item) {
    const q = session.quizState;
    if (!q) {
      session.quizState = buildQuizQuestion(word);
      return renderQuizCard(stage, word, item);
    }
    const isHeToEn = q.direction === 'he-en';
    const kindLabel = item.kind === 'requeue' ? 'Retry' : item.kind === 'new' ? 'New' : 'Review';
    const kindCls = item.kind === 'requeue' ? 'status-due' : item.kind === 'new' ? 'status-new' : 'status-learning';

    stage.innerHTML = `
      <div class="quiz-card">
        <div class="fc-meta">
          <div class="fc-meta-left">
            <span class="cat-pill ${catPillClass(word.category)}">${escapeHtml(word.category)}</span>
            ${word.source ? `<span class="fc-source">${escapeHtml(word.source)}</span>` : ''}
          </div>
          <span class="fc-queue-tag ${kindCls}">${kindLabel}</span>
        </div>

        <div class="quiz-prompt-box">
          <div class="quiz-dir-label">${isHeToEn ? 'Hebrew → English' : 'English → Hebrew'}</div>
          ${isHeToEn ? `
            <div class="quiz-prompt-he" dir="rtl">${escapeHtml(displayHe(word.hebrew))}</div>
            ${(state.settings.showTranslit || q.answered) && word.transliteration ? `<div class="fc-translit" style="margin-top:6px">${escapeHtml(word.transliteration)}</div>` : ''}
          ` : `
            <div class="quiz-prompt-en">${escapeHtml(word.english)}</div>
            ${word.pos ? `<div style="margin-top:6px"><span class="info-chip">${escapeHtml(word.pos)}</span></div>` : ''}
          `}
        </div>

        <div class="quiz-options">
          ${q.options.map((opt, idx) => {
            let cls = '';
            if (q.answered) {
              if (opt.id === word.id) cls = 'is-correct';
              else if (opt.id === q.selectedId) cls = 'is-wrong';
            }
            return `
              <button type="button" class="quiz-option ${cls}" data-opt-id="${escapeHtml(opt.id)}" ${q.answered ? 'disabled' : ''}>
                <span class="opt-num">${idx + 1}</span>
                ${isHeToEn
                  ? `<span>${escapeHtml(opt.english)}</span>`
                  : `<span class="opt-he" dir="rtl">${escapeHtml(displayHe(opt.hebrew))}</span>`
                }
              </button>
            `;
          }).join('')}
        </div>

        ${q.answered ? `
          <div class="quiz-feedback">
            <div class="quiz-feedback-head">
              <span class="quiz-result-badge ${q.wasCorrect ? 'ok' : 'err'}">
                ${q.wasCorrect ? 'Correct! Scheduled for review' : 'Not quite — re-queued for this session'}
              </span>
              ${word.root ? `<span class="info-chip">Root: <strong dir="rtl">${escapeHtml(word.root)}</strong></span>` : ''}
            </div>
            ${word.exampleHe ? `
              <div class="fc-example" style="margin-top:10px">
                <div class="fc-ex-he" dir="rtl">${escapeHtml(displayHe(word.exampleHe))}</div>
                ${word.exampleEn ? `<div class="fc-ex-en">${escapeHtml(word.exampleEn)}</div>` : ''}
              </div>
            ` : ''}
            ${word.note ? `<div class="fc-note"><strong>Note:</strong> ${escapeHtml(word.note)}</div>` : ''}
            <div style="margin-top:16px; display:flex; justify-content:flex-end;">
              <button type="button" class="btn btn-primary" id="quizNextBtn">Next Card →</button>
            </div>
          </div>
        ` : ''}
      </div>
    `;

    stage.querySelectorAll('.quiz-option').forEach(btn => {
      btn.addEventListener('click', () => handleQuizAnswer(btn.dataset.optId));
    });

    const nextBtn = document.getElementById('quizNextBtn');
    if (nextBtn) nextBtn.addEventListener('click', advanceQuizNext);
  }

  // ---------- Render: Library View ----------
  function populateSourceSuggestions() {
    const dl = document.getElementById('sourceSuggestions');
    if (!dl) return;
    const sources = new Set(['Sifsei Chaim', 'Halacha Sefer', 'Work Meeting', 'Bereshit', 'General', 'Song']);
    for (const w of (state.words || [])) {
      if (w && w.source && w.source.trim()) sources.add(w.source.trim());
    }
    for (const h of (state.heardInbox || [])) {
      if (h && h.source && h.source.trim()) sources.add(h.source.trim());
    }
    dl.innerHTML = [...sources]
      .sort((a, b) => a.localeCompare(b))
      .map(s => `<option value="${escapeHtml(s)}"></option>`)
      .join('');
  }

  function populateCategoryDropdowns() {
    const cats = allCategories();
    const filterSel = document.getElementById('libraryCategorySelect');
    const prev = filterSel.value || 'all';
    filterSel.innerHTML = `<option value="all">All categories</option>` +
      cats.map(c => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.label)}</option>`).join('');
    filterSel.value = [...filterSel.options].some(o => o.value === prev) ? prev : 'all';

    const formSel = document.getElementById('wfCategory');
    const prevF = formSel.value || '';
    formSel.innerHTML =
      cats.map(c => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.label)}</option>`).join('') +
      `<option value="__new__">+ New Category…</option>`;
    if (prevF && [...formSel.options].some(o => o.value === prevF)) formSel.value = prevF;

    const heardSel = document.getElementById('heardCategorySelect');
    if (heardSel) {
      const prevH = heardSel.value || 'auto';
      heardSel.innerHTML = `<option value="auto">Auto-detect</option>` +
        cats.map(c => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.label)}</option>`).join('') +
        `<option value="__new__">+ New Category…</option>`;
      heardSel.value = [...heardSel.options].some(o => o.value === prevH) ? prevH : 'auto';
    }
    populateSourceSuggestions();
  }

  function normalizeShoreshKey(raw) {
    return stripNiqqud(String(raw || ''))
      .replace(/ך/g, 'כ')
      .replace(/ם/g, 'מ')
      .replace(/ן/g, 'נ')
      .replace(/ף/g, 'פ')
      .replace(/ץ/g, 'צ')
      .replace(/[^\u05D0-\u05EAa-zA-Z0-9]/g, '')
      .toLowerCase();
  }

  function extractShoreshParts(rawRoot) {
    if (!rawRoot || !String(rawRoot).trim()) return [];
    const seen = new Set();
    const parts = [];
    for (const seg of String(rawRoot).split(/[\/,]/)) {
      const display = seg.trim();
      const key = normalizeShoreshKey(display);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      parts.push({ display, key });
    }
    return parts;
  }

  function buildShoreshGroups(list) {
    const keyCounts = new Map();
    const keyDisplay = new Map();

    for (const w of list) {
      const parts = extractShoreshParts(w.root);
      for (const p of parts) {
        keyCounts.set(p.key, (keyCounts.get(p.key) || 0) + 1);
        const cur = keyDisplay.get(p.key);
        if (!cur || (p.display.includes('-') && !cur.includes('-'))) {
          keyDisplay.set(p.key, p.display);
        }
      }
    }

    const groupMap = new Map();
    const noRoot = [];

    for (const w of list) {
      const parts = extractShoreshParts(w.root);
      if (!parts.length) {
        noRoot.push(w);
        continue;
      }
      // For compound roots (e.g. נ-ה-ל / י-צ-ר), place with its largest shared family
      let best = parts[0];
      let bestCount = keyCounts.get(best.key) || 0;
      for (let i = 1; i < parts.length; i++) {
        const c = keyCounts.get(parts[i].key) || 0;
        if (c > bestCount) {
          best = parts[i];
          bestCount = c;
        }
      }
      if (!groupMap.has(best.key)) {
        groupMap.set(best.key, {
          key: best.key,
          display: keyDisplay.get(best.key) || best.display,
          words: [],
        });
      }
      groupMap.get(best.key).words.push(w);
    }

    const groups = [...groupMap.values()];
    for (const g of groups) {
      g.words.sort((a, b) => stripNiqqud(a.hebrew).localeCompare(stripNiqqud(b.hebrew), 'he'));
    }
    noRoot.sort((a, b) => stripNiqqud(a.hebrew).localeCompare(stripNiqqud(b.hebrew), 'he'));
    return { groups, noRoot };
  }

  function renderLibraryRow(w) {
    const rSt = dirStatus(w.id, 'read');
    const pSt = hasPronunciation(w) ? dirStatus(w.id, 'pronounce') : null;
    const wSt = dirStatus(w.id, 'write');
    const pinned = state.daily.plannedIds.includes(w.id) && !state.daily.introducedIds.includes(w.id);
    const rInt = formatWordInterval(w.id, 'read');
    const pInt = pSt ? formatWordInterval(w.id, 'pronounce') : '';
    const wInt = formatWordInterval(w.id, 'write');
    const rootParts = extractShoreshParts(w.root);
    const rootHtml = rootParts.length
      ? `<span>שֹׁרֶשׁ: ${rootParts.map(p => `<button type="button" class="root-link" data-root="${escapeHtml(p.display)}" dir="rtl" title="Filter words by shoresh ${escapeHtml(p.display)}">${escapeHtml(p.display)}</button>`).join(' / ')}</span>`
      : '';
    return `
      <div class="lib-row" data-id="${escapeHtml(w.id)}">
        <div class="lib-he-wrap">
          <span class="lib-he" dir="rtl">${escapeHtml(displayHe(w.hebrew))}</span>
          ${w.transliteration ? `<span class="lib-translit">${escapeHtml(w.transliteration)}</span>` : ''}
        </div>
        <div class="lib-meaning-col">
          <div class="lib-meaning">${escapeHtml(w.english)}</div>
          <div class="lib-submeta">
            ${rootHtml}
            ${w.pos ? `<span>${escapeHtml(w.pos)}</span>` : ''}
            ${w.note ? `<span title="${escapeHtml(w.note)}">• note</span>` : ''}
          </div>
        </div>
        <div>
          <span class="cat-pill ${catPillClass(w.category)}">${escapeHtml(w.source || w.category)}</span>
        </div>
        <div class="lib-status-col">
          <div class="dual-dots">
            <span class="dir-pill st-${rSt}" title="Hebrew → English: ${rSt}${rInt ? ` (${rInt})` : ''}">Read${rSt === 'mastered' ? ' ✓' : rSt === 'due' ? ' !' : ''}</span>
            ${pSt ? `<span class="dir-pill st-${pSt}" title="Pronunciation: ${pSt}${pInt ? ` (${pInt})` : ''}">Say${pSt === 'mastered' ? ' ✓' : pSt === 'due' ? ' !' : ''}</span>` : ''}
            <span class="dir-pill st-${wSt}" title="Write Hebrew: ${wSt}${wInt ? ` (${wInt})` : ''}">Write${wSt === 'mastered' ? ' ✓' : wSt === 'due' ? ' !' : ''}</span>
          </div>
        </div>
        <div class="lib-actions">
          ${pSt ? `<button type="button" class="mini-action" data-act="pronounce" title="Practice pronunciation">🔊</button>` : ''}
          <button type="button" class="mini-action" data-act="write" title="Practice writing in Hebrew">✎</button>
          <button type="button" class="mini-action" data-act="pin" title="${pinned ? 'In today’s queue' : 'Pin to today’s queue'}">${pinned ? '★' : '☆'}</button>
          <button type="button" class="mini-action" data-act="edit" title="Edit word">Edit</button>
          <button type="button" class="mini-action danger" data-act="delete" title="Delete word">×</button>
        </div>
      </div>
    `;
  }

  function renderLibraryView() {
    const searchRaw = (document.getElementById('librarySearch').value || '').trim().toLowerCase();
    const searchPlain = stripNiqqud(searchRaw);
    const searchRootKey = normalizeShoreshKey(searchRaw);
    const cat = document.getElementById('libraryCategorySelect').value;
    const statusFilter = document.getElementById('libraryStatusSelect').value;
    const sortBy = document.getElementById('librarySortSelect').value;

    let list = [...state.words];

    if (cat !== 'all') list = list.filter(w => w.category === cat);
    if (statusFilter === 'needs-write') {
      list = list.filter(w => dirStatus(w.id, 'write') === 'new');
    } else if (statusFilter === 'needs-pronounce') {
      list = list.filter(w => hasPronunciation(w) && dirStatus(w.id, 'pronounce') === 'new');
    } else if (statusFilter !== 'all') {
      list = list.filter(w => wordStatus(w.id) === statusFilter);
    }
    if (searchRaw) {
      list = list.filter(w => {
        const hePlain = stripNiqqud(w.hebrew).toLowerCase();
        const heRaw = (w.hebrew || '').toLowerCase();
        const en = (w.english || '').toLowerCase();
        const tr = (w.transliteration || '').toLowerCase();
        const src = (w.source || '').toLowerCase();
        const root = stripNiqqud(w.root || '').toLowerCase();
        const rootParts = extractShoreshParts(w.root);
        const rootMatches = root.includes(searchPlain) ||
          (searchRootKey.length >= 2 && rootParts.some(p => p.key.includes(searchRootKey)));
        const note = (w.note || '').toLowerCase();
        return hePlain.includes(searchPlain) ||
          heRaw.includes(searchRaw) ||
          en.includes(searchRaw) ||
          tr.includes(searchRaw) ||
          src.includes(searchRaw) ||
          rootMatches ||
          note.includes(searchRaw);
      });
    }

    const isShoreshSort = sortBy === 'shoresh-families' || sortBy === 'shoresh';

    if (sortBy === 'hebrew') {
      list.sort((a, b) => stripNiqqud(a.hebrew).localeCompare(stripNiqqud(b.hebrew), 'he'));
    } else if (sortBy === 'english') {
      list.sort((a, b) => (a.english || '').localeCompare(b.english || ''));
    } else if (sortBy === 'due') {
      const nextDue = id => Math.min(
        getSrs(id, 'read')?.due || Infinity,
        getSrs(id, 'pronounce')?.due || Infinity,
        getSrs(id, 'write')?.due || Infinity
      );
      list.sort((a, b) => nextDue(a.id) - nextDue(b.id));
    } else if (sortBy === 'recent') {
      list.sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));
    }

    const container = document.getElementById('libraryList');
    if (!list.length) {
      document.getElementById('libraryCountSub').textContent =
        `Showing 0 of ${state.words.length} words — click any word to study, or ✎ to practice writing it.`;
      container.innerHTML = `<div class="empty-daily-card">No words match your filters. Try clearing your search or click <strong>+ Add Word</strong>.</div>`;
      return;
    }

    if (isShoreshSort) {
      const { groups, noRoot } = buildShoreshGroups(list);
      const sharedFamilies = groups.filter(g => g.words.length >= 2);

      document.getElementById('libraryCountSub').textContent =
        `Showing ${list.length} of ${state.words.length} words (${sharedFamilies.length} shared shoresh ${sharedFamilies.length === 1 ? 'family' : 'families'}) — click any shoresh to filter, or click a word to study.`;

      const renderFamilyGroup = g => `
        <div class="lib-shoresh-group">
          <div class="lib-shoresh-header">
            <div class="lib-shoresh-title">
              <span class="lib-shoresh-label">שֹׁרֶשׁ</span>
              <button type="button" class="lib-shoresh-root" data-root="${escapeHtml(g.display)}" dir="rtl" title="Filter to words with shoresh ${escapeHtml(g.display)}">${escapeHtml(g.display)}</button>
            </div>
            <span class="lib-shoresh-count">${g.words.length} related words</span>
          </div>
          ${g.words.map(renderLibraryRow).join('')}
        </div>
      `;

      const htmlParts = [];
      if (sortBy === 'shoresh-families') {
        const families = [...sharedFamilies].sort((a, b) =>
          (b.words.length - a.words.length) || a.key.localeCompare(b.key, 'he')
        );
        const singles = groups
          .filter(g => g.words.length === 1)
          .sort((a, b) => a.key.localeCompare(b.key, 'he'));

        families.forEach(g => htmlParts.push(renderFamilyGroup(g)));

        if (singles.length) {
          if (families.length) {
            htmlParts.push(`<div class="lib-section-divider">Single-word roots (${singles.length})</div>`);
          }
          singles.forEach(g => htmlParts.push(renderLibraryRow(g.words[0])));
        }
      } else {
        const sortedGroups = [...groups].sort((a, b) => a.key.localeCompare(b.key, 'he'));
        sortedGroups.forEach(g => {
          if (g.words.length >= 2) {
            htmlParts.push(renderFamilyGroup(g));
          } else {
            htmlParts.push(renderLibraryRow(g.words[0]));
          }
        });
      }

      if (noRoot.length) {
        htmlParts.push(`<div class="lib-section-divider">No root listed (${noRoot.length})</div>`);
        noRoot.forEach(w => htmlParts.push(renderLibraryRow(w)));
      }

      container.innerHTML = htmlParts.join('');
    } else {
      document.getElementById('libraryCountSub').textContent =
        `Showing ${list.length} of ${state.words.length} words — click any word to study, or ✎ to practice writing it.`;
      container.innerHTML = list.map(renderLibraryRow).join('');
    }

    container.querySelectorAll('[data-root]').forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation();
        const targetRoot = btn.dataset.root || '';
        const searchEl = document.getElementById('librarySearch');
        if (!searchEl) return;
        if (searchEl.value.trim() === targetRoot) {
          searchEl.value = '';
        } else {
          searchEl.value = targetRoot;
        }
        renderLibraryView();
      });
    });

    container.querySelectorAll('.lib-row').forEach(row => {
      const id = row.dataset.id;
      const pronBtn = row.querySelector('[data-act="pronounce"]');
      if (pronBtn) {
        pronBtn.addEventListener('click', e => {
          e.stopPropagation();
          startSession({
            mode: 'pronounce',
            customItems: [{ id, kind: dirStatus(id, 'pronounce') === 'new' ? 'new' : 'review', cardMode: 'pronounce', dir: 'pronounce' }],
          });
        });
      }
      row.querySelector('[data-act="write"]').addEventListener('click', e => {
        e.stopPropagation();
        startSession({
          mode: 'write',
          customItems: [{ id, kind: dirStatus(id, 'write') === 'new' ? 'new' : 'review', cardMode: 'write', dir: 'write' }],
        });
      });
      row.querySelector('[data-act="pin"]').addEventListener('click', e => {
        e.stopPropagation();
        if (!state.daily.plannedIds.includes(id)) {
          state.daily.plannedIds.unshift(id);
          saveState();
          showToast('Pinned to Today’s queue!');
          renderLibraryView();
        } else {
          showToast('Already in Today’s queue.');
        }
      });
      row.querySelector('[data-act="edit"]').addEventListener('click', e => {
        e.stopPropagation();
        openWordModal(id);
      });
      row.querySelector('[data-act="delete"]').addEventListener('click', e => {
        e.stopPropagation();
        const w = wordById(id);
        if (!w) return;
        if (confirm(`Delete "${w.hebrew}" (${w.english})?`)) {
          state.words = state.words.filter(x => x.id !== id);
          if (!Array.isArray(state.deletedIds)) state.deletedIds = [];
          if (!state.deletedIds.includes(id)) state.deletedIds.push(id);
          delete state.srs[id];
          if (state.srsWrite) delete state.srsWrite[id];
          if (state.srsPronounce) delete state.srsPronounce[id];
          state.daily.plannedIds = state.daily.plannedIds.filter(x => x !== id);
          state.daily.introducedIds = state.daily.introducedIds.filter(x => x !== id);
          saveState();
          syncHeaderToggles();
          renderLibraryView();
          showToast('Word deleted.');
        }
      });
      row.addEventListener('click', () => {
        const word = wordById(id);
        if (!word) return;
        const customItems = buildDualItemsForWords([word], 'review').map(it => ({
          ...it,
          kind: dirStatus(it.id, it.dir) === 'new' ? 'new' : 'review',
        }));
        startSession({ mode: 'daily', customItems });
      });
    });
  }

  // ---------- Add / Edit Word Modal ----------
  let pendingInboxClearId = null;

  function openWordModal(editId = null, prefill = null) {
    const backdrop = document.getElementById('wordModalBackdrop');
    const title = document.getElementById('wordModalTitle');
    const w = editId ? wordById(editId) : null;
    pendingInboxClearId = prefill?.inboxId || null;

    title.textContent = w ? 'Edit Word' : 'Add Word';
    document.getElementById('wfId').value = w ? w.id : '';
    document.getElementById('wfHebrew').value = w ? w.hebrew : (prefill?.hebrew || '');
    document.getElementById('wfTranslit').value = w ? (w.transliteration || '') : (prefill?.transliteration || '');
    document.getElementById('wfEnglish').value = w ? w.english : (prefill?.english || '');
    document.getElementById('wfCategory').value = w ? w.category : (prefill?.category && prefill.category !== 'auto' ? prefill.category : 'Work & Tech');
    document.getElementById('wfSource').value = w ? (w.source || '') : (prefill?.source || '');
    document.getElementById('wfRoot').value = w ? (w.root || '') : (prefill?.root || '');
    document.getElementById('wfPos').value = w ? (w.pos || 'noun') : (prefill?.pos || 'noun');
    document.getElementById('wfNote').value = w ? (w.note || '') : (prefill?.note || '');
    document.getElementById('wfExampleHe').value = w ? (w.exampleHe || '') : (prefill?.exampleHe || '');
    document.getElementById('wfExampleEn').value = w ? (w.exampleEn || '') : (prefill?.exampleEn || '');

    const wfNewRow = document.getElementById('wfNewCatRow');
    if (wfNewRow) wfNewRow.classList.add('hidden');
    backdrop.classList.remove('hidden');
    setTimeout(() => document.getElementById('wfHebrew').focus(), 40);
  }

  function closeWordModal() {
    pendingInboxClearId = null;
    document.getElementById('wordModalBackdrop').classList.add('hidden');
  }

  function saveWordForm(e) {
    e.preventDefault();
    const id = document.getElementById('wfId').value.trim();
    const chosenCat = document.getElementById('wfCategory').value;
    if (chosenCat === '__new__') {
      showToast('Finish adding your new category first.');
      return;
    }
    const payload = {
      hebrew: document.getElementById('wfHebrew').value.trim(),
      transliteration: document.getElementById('wfTranslit').value.trim(),
      english: document.getElementById('wfEnglish').value.trim(),
      category: chosenCat,
      source: document.getElementById('wfSource').value.trim() || 'Custom',
      root: document.getElementById('wfRoot').value.trim() || null,
      pos: document.getElementById('wfPos').value,
      note: document.getElementById('wfNote').value.trim(),
      exampleHe: document.getElementById('wfExampleHe').value.trim(),
      exampleEn: document.getElementById('wfExampleEn').value.trim(),
    };

    if (!payload.hebrew || !payload.english) return;

    // Gentle duplicate check when adding a brand-new word
    if (!id && window.HebrewAI) {
      const dup = window.HebrewAI.findDuplicateWord(payload.hebrew, state.words);
      if (dup) {
        const proceed = confirm(`"${dup.hebrew}" (${dup.english}) is already in your library. Add this entry anyway?`);
        if (!proceed) return;
      }
    }

    const now = Date.now();
    if (id) {
      const idx = state.words.findIndex(w => w.id === id);
      if (idx !== -1) {
        state.words[idx] = { ...state.words[idx], ...payload, updatedAt: now };
        showToast('Word updated.');
      }
    } else {
      const newWord = { id: uid(), ...payload, addedAt: now, updatedAt: now };
      state.words.unshift(newWord);
      showToast('Word added to library!');
    }

    if (pendingInboxClearId) {
      removeHeardInboxItem(pendingInboxClearId, { silent: true });
      pendingInboxClearId = null;
    }

    populateSourceSuggestions();
    saveState();
    syncHeaderToggles();
    closeWordModal();
    if (!document.getElementById('heardModalBackdrop').classList.contains('hidden')) {
      renderHeardModal();
    }
    if (activeView === 'library') renderLibraryView();
    if (activeView === 'today') renderTodayView();
  }

  // ---------- Heard Words Inbox & AI Decoder ----------
  const hebrewAI = window.HebrewAI || null;
  let aiCfg = hebrewAI ? hebrewAI.loadAiConfig() : { apiKey: '', model: 'gemini-helium' };
  const heardState = {
    decoding: false,
    inputKind: 'hebrew', // 'hebrew' | 'english'
    results: [], // [{ inboxId, heard, context, source, kind, ambiguous, candidates: [{ ..., selected }] }]
  };

  function setHeardInputKind(kind) {
    heardState.inputKind = kind === 'english' ? 'english' : 'hebrew';
    const isEn = heardState.inputKind === 'english';

    document.querySelectorAll('.inbox-mode-tab').forEach(btn => {
      const active = btn.dataset.inboxKind === heardState.inputKind;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    });

    const lbl = document.getElementById('heardRawLabel');
    const rawInp = document.getElementById('heardRawInput');
    const ctxInp = document.getElementById('heardContextInput');
    if (lbl) {
      lbl.textContent = isEn
        ? 'English word(s) or phrase(s) to learn in Hebrew *'
        : 'Word(s) you heard or read *';
    }
    if (rawInp) {
      rawInp.placeholder = isEn
        ? 'e.g. humility, to be addicted — or paste one per line'
        : 'e.g. sochel, מִסְמָךְ — or paste one per line';
    }
    if (ctxInp) {
      ctxInp.placeholder = isEn
        ? 'e.g. Mussar / Sefarim, everyday spoken, work meeting'
        : 'e.g. snake, halachic ruling, mobile dev meeting';
    }
    renderHeardModal();
  }

  function renderAiSettings() {
    const keyInp = document.getElementById('aiKeyInput');
    const modelSel = document.getElementById('aiModelSelect');
    const badge = document.getElementById('aiStatusBadge');
    const statusText = document.getElementById('aiStatusText');
    const removeBtn = document.getElementById('aiRemoveKeyBtn');
    if (!keyInp || !badge) return;

    keyInp.value = aiCfg.apiKey || '';
    if (modelSel) modelSel.value = aiCfg.model || 'gemini-helium';

    const ready = hebrewAI && hebrewAI.isAiConfigured(aiCfg);
    statusText.classList.remove('is-error');
    badge.className = 'status-badge';
    if (ready) {
      badge.classList.add('status-done');
      badge.textContent = 'Ready';
      statusText.textContent = `Connected to ${aiCfg.model} — ready to decode Hebrew & translate English words with preview & confirm.`;
    } else {
      badge.classList.add('status-new');
      badge.textContent = 'Not configured';
      statusText.textContent = 'Decode heard/read Hebrew or translate English words into full Hebrew flashcards (with niqqud, root & examples) — always previewed before saving.';
    }
    if (removeBtn) removeBtn.classList.toggle('hidden', !ready);
  }

  function removeHeardInboxItem(itemId, { silent = false } = {}) {
    if (!Array.isArray(state.heardInbox)) state.heardInbox = [];
    if (!Array.isArray(state.deletedHeardIds)) state.deletedHeardIds = [];
    state.heardInbox = state.heardInbox.filter(it => it.id !== itemId);
    if (!state.deletedHeardIds.includes(itemId)) state.deletedHeardIds.push(itemId);
    if (!silent) {
      saveState();
      updateHeardBadges();
      renderHeardModal();
    }
  }

  function openHeardModal() {
    const backdrop = document.getElementById('heardModalBackdrop');
    if (!backdrop) return;
    backdrop.classList.remove('hidden');
    setHeardInputKind(heardState.inputKind);
    setTimeout(() => {
      const inp = document.getElementById('heardRawInput');
      if (inp) inp.focus();
    }, 40);
  }

  function closeHeardModal() {
    const backdrop = document.getElementById('heardModalBackdrop');
    if (backdrop) backdrop.classList.add('hidden');
  }

  function saveFormToHeardInbox() {
    const rawInp = document.getElementById('heardRawInput');
    const ctxInp = document.getElementById('heardContextInput');
    const srcInp = document.getElementById('heardSourceInput');
    const catSel = document.getElementById('heardCategorySelect');
    const rawText = (rawInp?.value || '').trim();
    if (!rawText) {
      showToast(heardState.inputKind === 'english'
        ? 'Type at least one English word or phrase.'
        : 'Type at least one word you heard or read.');
      if (rawInp) rawInp.focus();
      return [];
    }

    const chosenCat = catSel && catSel.value && catSel.value !== '__new__' ? catSel.value : 'auto';
    const chosenSource = (srcInp?.value || '').trim();
    const chosenKind = heardState.inputKind === 'english' ? 'english' : 'hebrew';
    const parsed = hebrewAI
      ? hebrewAI.parseHeardInput(rawText, ctxInp?.value || '', chosenCat, chosenSource, chosenKind)
      : [{ raw: rawText, context: (ctxInp?.value || '').trim(), category: chosenCat, source: chosenSource, kind: chosenKind }];

    if (!parsed.length) return [];
    if (!Array.isArray(state.heardInbox)) state.heardInbox = [];

    const created = [];
    const now = Date.now();
    parsed.forEach((p, idx) => {
      const item = {
        id: uid('heard'),
        raw: p.raw,
        context: p.context || '',
        category: p.category || 'auto',
        source: p.source || '',
        kind: p.kind === 'english' ? 'english' : 'hebrew',
        createdAt: now + idx,
      };
      state.heardInbox.unshift(item);
      created.push(item);
    });

    if (rawInp) rawInp.value = '';
    if (ctxInp) ctxInp.value = '';
    populateSourceSuggestions();
    saveState();
    updateHeardBadges();
    renderHeardModal();
    return created;
  }

  async function runHeardAiDecode(items) {
    if (!items || !items.length) {
      showToast('Nothing to decode yet.');
      return;
    }
    if (!hebrewAI || !hebrewAI.isAiConfigured(aiCfg)) {
      showToast('Add a free Gemini API key in Settings → AI Word Decoder, or tap Copy List.');
      return;
    }
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      showToast('You are offline — your words are saved in Inbox to decode once online.');
      return;
    }

    heardState.decoding = true;
    heardState.results = [];
    renderHeardModal();

    try {
      const decoded = await hebrewAI.decodeHeardWords({
        items,
        apiKey: aiCfg.apiKey,
        model: aiCfg.model,
        existingWords: state.words,
        availableCategories: allCategories().map(c => c.id),
      });

      heardState.results = decoded.map(group => ({
        ...group,
        candidates: group.candidates.map((cand, idx) => ({
          ...cand,
          // Auto-select ONLY if unambiguous single match AND not a duplicate
          selected: !group.ambiguous && group.candidates.length === 1 && idx === 0 && !cand.duplicateOf,
        })),
      }));

      if (!heardState.results.some(g => g.candidates.length)) {
        showToast('No Hebrew matches found — try adding a short context hint.');
      }
    } catch (err) {
      showToast(err?.message || 'AI decode failed.');
    } finally {
      heardState.decoding = false;
      renderHeardModal();
    }
  }

  function addSelectedDecodedWords() {
    let addedCount = 0;
    const processedInboxIds = new Set();
    const now = Date.now();

    for (const group of heardState.results) {
      const picked = group.candidates.filter(c => c.selected);
      for (const c of picked) {
        state.words.unshift({
          id: uid(),
          hebrew: c.hebrew,
          transliteration: c.transliteration,
          english: c.english,
          category: c.category,
          source: c.source || c.category,
          root: c.root || null,
          pos: c.pos || 'noun',
          exampleHe: c.exampleHe || '',
          exampleEn: c.exampleEn || '',
          note: c.note || '',
          addedAt: now + addedCount,
          updatedAt: now + addedCount,
        });
        addedCount += 1;
      }
      if (picked.length && group.inboxId) {
        processedInboxIds.add(group.inboxId);
      }
    }

    if (!addedCount) {
      showToast('Select at least one flashcard to add.');
      return;
    }

    processedInboxIds.forEach(id => removeHeardInboxItem(id, { silent: true }));
    heardState.results = [];
    populateSourceSuggestions();
    saveState();
    syncHeaderToggles();
    renderHeardModal();
    if (activeView === 'library') renderLibraryView();
    if (activeView === 'today') renderTodayView();
    showToast(`Added ${addedCount} word${addedCount === 1 ? '' : 's'} to your library!`);
  }

  async function copyHeardInboxToClipboard() {
    const items = state.heardInbox || [];
    if (!items.length) return;
    const text = hebrewAI
      ? hebrewAI.formatInboxForCopy(items)
      : items.map(it => it.context ? `${it.raw} (${it.context})` : it.raw).join('\n');

    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
      }
      showToast(`Copied ${items.length} word${items.length === 1 ? '' : 's'} to clipboard!`);
    } catch {
      showToast('Could not copy automatically — select text manually.');
    }
  }

  function renderHeardModal() {
    const inbox = Array.isArray(state.heardInbox) ? state.heardInbox : [];
    const aiReady = !!(hebrewAI && hebrewAI.isAiConfigured(aiCfg));

    // Preview section
    const previewSection = document.getElementById('heardPreviewSection');
    const previewList = document.getElementById('heardPreviewList');
    const addSelectedBtn = document.getElementById('heardAddSelectedBtn');
    const decodeInputBtn = document.getElementById('heardDecodeInputBtn');

    if (decodeInputBtn) {
      const isEn = heardState.inputKind === 'english';
      decodeInputBtn.disabled = heardState.decoding;
      decodeInputBtn.textContent = heardState.decoding
        ? (isEn ? 'Translating…' : 'Decoding…')
        : (aiReady ? (isEn ? '✨ Translate to Hebrew' : '✨ Decode Now') : (isEn ? '✨ Translate (Setup AI)' : '✨ Decode (Setup AI)'));
    }

    if (previewSection && previewList) {
      if (heardState.decoding) {
        previewSection.classList.remove('hidden');
        previewList.innerHTML = `<div class="heard-loading">${heardState.inputKind === 'english' ? 'Translating' : 'Decoding'} with ${escapeHtml(aiCfg.model || 'Gemini')}…</div>`;
        if (addSelectedBtn) addSelectedBtn.classList.add('hidden');
      } else if (heardState.results.length) {
        previewSection.classList.remove('hidden');
        let selectedCount = 0;
        heardState.results.forEach(g => g.candidates.forEach(c => { if (c.selected) selectedCount++; }));

        previewList.innerHTML = heardState.results.map((group, gIdx) => `
          <div class="heard-group">
            <div class="heard-group-head">
              <div>
                ${group.kind === 'english' ? 'English → Hebrew:' : 'Captured:'} <span class="heard-group-heard">${escapeHtml(group.heard)}</span>
                ${group.source ? `<span> · ${escapeHtml(group.source)}</span>` : ''}
                ${group.context ? `<span> · ${escapeHtml(group.context)}</span>` : ''}
              </div>
              <span>${group.ambiguous ? 'Pick the right match(es)' : 'Review & confirm'}</span>
            </div>
            ${group.candidates.length ? group.candidates.map((c, cIdx) => `
              <div class="heard-cand-card ${c.selected ? 'is-selected' : ''}" data-g="${gIdx}" data-c="${cIdx}">
                <input type="checkbox" class="heard-cand-check" ${c.selected ? 'checked' : ''} aria-label="Select ${escapeHtml(c.hebrew)}" />
                <div class="heard-cand-body">
                  <div class="heard-cand-top">
                    <div>
                      <span class="heard-cand-he" dir="rtl">${escapeHtml(c.hebrew)}</span>
                      ${c.transliteration ? ` <span class="heard-cand-translit">${escapeHtml(c.transliteration)}</span>` : ''}
                    </div>
                    <button type="button" class="mini-action" data-act="edit-cand" data-g="${gIdx}" data-c="${cIdx}">Edit</button>
                  </div>
                  <div class="heard-cand-en">${escapeHtml(c.english)}</div>
                  ${c.why ? `<div class="heard-cand-why">${escapeHtml(c.why)}</div>` : ''}
                  <div class="heard-cand-badges">
                    <span class="cat-pill ${catPillClass(c.category)}">${escapeHtml(categoryMeta(c.category).label)}</span>
                    ${c.source && c.source !== c.category ? `<span class="info-chip">${escapeHtml(c.source)}</span>` : ''}
                    ${c.root ? `<span class="info-chip">שֹׁרֶשׁ: <strong dir="rtl">${escapeHtml(c.root)}</strong></span>` : ''}
                    ${c.pos ? `<span class="info-chip">${escapeHtml(c.pos)}</span>` : ''}
                    ${c.duplicateOf ? `<span class="heard-dup-badge" title="Matches existing entry: ${escapeHtml(c.duplicateOf.hebrew)} (${escapeHtml(c.duplicateOf.english)})">Already in Library</span>` : ''}
                  </div>
                  ${c.exampleHe ? `
                    <div class="heard-cand-ex">
                      <div class="heard-cand-ex-he" dir="rtl">${escapeHtml(c.exampleHe)}</div>
                      ${c.exampleEn ? `<div class="heard-cand-ex-en">${escapeHtml(c.exampleEn)}</div>` : ''}
                    </div>
                  ` : ''}
                </div>
              </div>
            `).join('') : `<div class="heard-empty">No matches returned for "${escapeHtml(group.heard)}".</div>`}
          </div>
        `).join('');

        if (addSelectedBtn) {
          addSelectedBtn.classList.remove('hidden');
          addSelectedBtn.disabled = selectedCount === 0;
          addSelectedBtn.textContent = selectedCount > 0
            ? `Add Selected to Library (${selectedCount})`
            : 'Select match(es) to add';
        }

        previewList.querySelectorAll('.heard-cand-card').forEach(card => {
          const gIdx = Number(card.dataset.g);
          const cIdx = Number(card.dataset.c);
          card.addEventListener('click', e => {
            if (e.target.closest('[data-act="edit-cand"]')) return;
            const cand = heardState.results[gIdx]?.candidates?.[cIdx];
            if (!cand) return;
            cand.selected = !cand.selected;
            renderHeardModal();
          });
        });

        previewList.querySelectorAll('[data-act="edit-cand"]').forEach(btn => {
          btn.addEventListener('click', e => {
            e.stopPropagation();
            const gIdx = Number(btn.dataset.g);
            const cIdx = Number(btn.dataset.c);
            const group = heardState.results[gIdx];
            const cand = group?.candidates?.[cIdx];
            if (!cand) return;
            openWordModal(null, { ...cand, inboxId: group.inboxId });
          });
        });
      } else {
        previewSection.classList.add('hidden');
        previewList.innerHTML = '';
      }
    }

    // Saved Inbox section
    const inboxTitle = document.getElementById('heardInboxTitle');
    const inboxList = document.getElementById('heardInboxList');
    const decodeAllBtn = document.getElementById('heardDecodeAllBtn');
    const copyAllBtn = document.getElementById('heardCopyAllBtn');
    const clearAllBtn = document.getElementById('heardClearAllBtn');

    if (inboxTitle) inboxTitle.textContent = `Saved Inbox (${inbox.length})`;
    if (decodeAllBtn) {
      decodeAllBtn.classList.toggle('hidden', inbox.length === 0);
      decodeAllBtn.disabled = heardState.decoding;
      decodeAllBtn.textContent = inbox.length > 12 ? '✨ Decode Next 12' : `✨ Decode All (${inbox.length})`;
    }
    if (copyAllBtn) copyAllBtn.classList.toggle('hidden', inbox.length === 0);
    if (clearAllBtn) clearAllBtn.classList.toggle('hidden', inbox.length === 0);

    if (inboxList) {
      if (!inbox.length) {
        inboxList.innerHTML = `<div class="heard-empty">Your Word Inbox is empty. Capture Hebrew you hear/read or English words you want in Hebrew — works offline and syncs across your devices.</div>`;
      } else {
        inboxList.innerHTML = inbox.map(it => `
          <div class="heard-inbox-item" data-id="${escapeHtml(it.id)}">
            <div class="heard-item-main">
              <div class="heard-item-word">${escapeHtml(it.raw)}</div>
              <div class="heard-item-meta">
                ${it.kind === 'english' ? `<span class="inbox-kind-badge">EN → HE</span>` : ''}
                ${it.category && it.category !== 'auto' ? `<span class="cat-pill ${catPillClass(it.category)}">${escapeHtml(categoryMeta(it.category).label)}</span>` : ''}
                ${it.source ? `<span class="info-chip">${escapeHtml(it.source)}</span>` : ''}
                ${it.context ? `<span>${escapeHtml(it.context)}</span>` : ''}
              </div>
            </div>
            <div class="heard-item-actions">
              <button type="button" class="mini-action" data-act="decode-one" title="${it.kind === 'english' ? 'Translate to Hebrew with AI' : 'Decode with AI'}" ${heardState.decoding ? 'disabled' : ''}>✨</button>
              <button type="button" class="mini-action" data-act="manual-one" title="Fill in manually">Edit</button>
              <button type="button" class="mini-action danger" data-act="delete-one" title="Remove">×</button>
            </div>
          </div>
        `).join('');

        inboxList.querySelectorAll('.heard-inbox-item').forEach(row => {
          const itemId = row.dataset.id;
          const item = inbox.find(x => x.id === itemId);
          if (!item) return;

          row.querySelector('[data-act="decode-one"]').addEventListener('click', () => runHeardAiDecode([item]));
          row.querySelector('[data-act="manual-one"]').addEventListener('click', () => {
            const isEnglish = item.kind === 'english';
            const isHebrew = !isEnglish && /[\u0590-\u05FF]/.test(item.raw);
            openWordModal(null, {
              inboxId: item.id,
              hebrew: isHebrew ? item.raw : '',
              transliteration: (!isEnglish && !isHebrew) ? item.raw : '',
              english: isEnglish ? item.raw : '',
              source: item.source || '',
              note: item.context ? `Context: ${item.context}` : '',
              category: item.category && item.category !== 'auto' ? item.category : 'General',
            });
          });
          row.querySelector('[data-act="delete-one"]').addEventListener('click', () => removeHeardInboxItem(itemId));
        });
      }
    }
  }

  // ---------- Render: Settings View ----------
  function renderSettingsView() {
    document.getElementById('settingDailyGoal').textContent = state.settings.dailyGoal;
    document.getElementById('settingNiqqud').checked = state.settings.showNiqqud;
    document.getElementById('settingTranslit').checked = state.settings.showTranslit;
    const fcDirEl = document.getElementById('settingFlashcardDir');
    if (fcDirEl) fcDirEl.value = state.settings.flashcardDirection || 'he-en';
    document.getElementById('settingQuizDir').value = state.settings.quizDirection;
    document.getElementById('settingDark').checked = state.settings.theme === 'dark';
    renderSyncSettings();
    renderAiSettings();
  }

  function downloadFile(filename, content, mime) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  function exportCsv() {
    const header = ['Hebrew', 'PlainHebrew', 'Transliteration', 'English', 'Category', 'Source', 'Root', 'POS', 'ExampleHe', 'ExampleEn', 'Note'];
    const q = s => `"${String(s || '').replace(/"/g, '""')}"`;
    const rows = state.words.map(w => [
      w.hebrew, stripNiqqud(w.hebrew), w.transliteration, w.english,
      w.category, w.source, w.root, w.pos, w.exampleHe, w.exampleEn, w.note,
    ].map(q).join(','));
    downloadFile(`hebrew-vocab-${todayKey()}.csv`, '\uFEFF' + [header.join(','), ...rows].join('\n'), 'text/csv;charset=utf-8');
    showToast('Exported CSV flashcards!');
  }

  // ---------- Toast ----------
  function showToast(msg) {
    const container = document.getElementById('toastContainer');
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = msg;
    container.appendChild(el);
    setTimeout(() => el.remove(), 2600);
  }

  // ---------- Event Wiring ----------
  function wireEvents() {
    // Nav
    document.getElementById('brandHomeBtn').addEventListener('click', () => switchView('today'));
    document.querySelectorAll('.nav-tab').forEach(btn => {
      btn.addEventListener('click', () => switchView(btn.dataset.view));
    });

    // Global Toggles
    document.getElementById('toggleNiqqudBtn').addEventListener('click', () => {
      state.settings.showNiqqud = !state.settings.showNiqqud;
      saveState({ isSettings: true });
      syncHeaderToggles();
      rerenderActiveView();
    });

    document.getElementById('toggleTranslitBtn').addEventListener('click', () => {
      state.settings.showTranslit = !state.settings.showTranslit;
      saveState({ isSettings: true });
      syncHeaderToggles();
      rerenderActiveView();
    });

    document.getElementById('toggleThemeBtn').addEventListener('click', () => {
      state.settings.theme = state.settings.theme === 'dark' ? 'light' : 'dark';
      saveState({ isSettings: true });
      syncHeaderToggles();
      if (activeView === 'settings') renderSettingsView();
    });

    const syncPillBtn = document.getElementById('syncStatusBtn');
    if (syncPillBtn) {
      syncPillBtn.addEventListener('click', () => {
        if (computeVisualSyncStatus() === 'error') {
          switchView('settings');
          const card = document.getElementById('githubSyncCard');
          if (card) card.scrollIntoView({ behavior: 'smooth', block: 'center' });
        } else {
          runGitHubSync({ mode: 'sync', silent: false });
        }
      });
    }

    // Today actions
    document.getElementById('startDailyBtn').addEventListener('click', () => startSession({ mode: 'daily' }));
    const startPronounceBtn = document.getElementById('startPronounceBtn');
    if (startPronounceBtn) {
      startPronounceBtn.addEventListener('click', () => startSession({ mode: 'pronounce' }));
    }
    const startWriteBtn = document.getElementById('startWriteBtn');
    if (startWriteBtn) {
      startWriteBtn.addEventListener('click', () => startSession({ mode: 'write' }));
    }
    document.getElementById('startQuizBtn').addEventListener('click', () => startSession({ mode: 'quiz' }));
    const openHeardTodayBtn = document.getElementById('openHeardTodayBtn');
    if (openHeardTodayBtn) openHeardTodayBtn.addEventListener('click', openHeardModal);
    document.getElementById('learnMoreBtn').addEventListener('click', () => startSession({ mode: 'daily', extraNew: true }));
    document.getElementById('shuffleTodayBtn').addEventListener('click', swapUnstartedTodayWords);

    // Study actions
    document.getElementById('exitStudyBtn').addEventListener('click', () => switchView('today'));
    document.querySelectorAll('.mode-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const nextMode = btn.dataset.mode;
        if (nextMode !== activeCardMode(currentSessionItem()) || session.mode === 'daily') {
          session.mode = nextMode;
          prepareCurrentItem();
          renderStudyView();
        }
      });
    });

    // Library actions
    document.getElementById('addWordBtn').addEventListener('click', () => openWordModal(null));
    const openHeardLibBtn = document.getElementById('openHeardLibBtn');
    if (openHeardLibBtn) openHeardLibBtn.addEventListener('click', openHeardModal);
    ['librarySearch', 'libraryCategorySelect', 'libraryStatusSelect', 'librarySortSelect'].forEach(id => {
      const el = document.getElementById(id);
      el.addEventListener(id === 'librarySearch' ? 'input' : 'change', renderLibraryView);
    });

    // Modal (Add/Edit Word)
    document.getElementById('closeWordModalBtn').addEventListener('click', closeWordModal);
    document.getElementById('cancelWordModalBtn').addEventListener('click', closeWordModal);
    document.getElementById('wordModalBackdrop').addEventListener('click', e => {
      if (e.target.id === 'wordModalBackdrop') closeWordModal();
    });
    document.getElementById('wordForm').addEventListener('submit', saveWordForm);

    // Inline "+ New Category…" creator for both Add Word and Word Inbox modals
    const wireInlineCategoryCreator = ({ selectId, rowId, inputId, addBtnId, cancelBtnId, fallbackValue }) => {
      const sel = document.getElementById(selectId);
      const row = document.getElementById(rowId);
      const inp = document.getElementById(inputId);
      const addBtn = document.getElementById(addBtnId);
      const cancelBtn = document.getElementById(cancelBtnId);
      if (!sel || !row || !inp || !addBtn || !cancelBtn) return;

      let prevVal = sel.value || fallbackValue;

      const closeInline = (restorePrev = true) => {
        row.classList.add('hidden');
        inp.value = '';
        if (restorePrev && sel.value === '__new__') {
          sel.value = [...sel.options].some(o => o.value === prevVal) ? prevVal : fallbackValue;
        }
      };

      const commitNew = () => {
        const createdId = addCustomCategory(inp.value);
        if (!createdId) {
          showToast('Enter a category name.');
          inp.focus();
          return;
        }
        sel.value = createdId;
        prevVal = createdId;
        closeInline(false);
      };

      sel.addEventListener('change', () => {
        if (sel.value === '__new__') {
          row.classList.remove('hidden');
          setTimeout(() => inp.focus(), 20);
        } else {
          prevVal = sel.value;
          row.classList.add('hidden');
        }
      });

      addBtn.addEventListener('click', commitNew);
      cancelBtn.addEventListener('click', () => closeInline(true));
      inp.addEventListener('keydown', e => {
        if (e.key === 'Enter') {
          e.preventDefault();
          commitNew();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          closeInline(true);
        }
      });
    };

    wireInlineCategoryCreator({
      selectId: 'wfCategory',
      rowId: 'wfNewCatRow',
      inputId: 'wfNewCatInput',
      addBtnId: 'wfNewCatAddBtn',
      cancelBtnId: 'wfNewCatCancelBtn',
      fallbackValue: 'Work & Tech',
    });

    wireInlineCategoryCreator({
      selectId: 'heardCategorySelect',
      rowId: 'heardNewCatRow',
      inputId: 'heardNewCatInput',
      addBtnId: 'heardNewCatAddBtn',
      cancelBtnId: 'heardNewCatCancelBtn',
      fallbackValue: 'auto',
    });

    // Modal (Word Inbox & AI Decode / Translate)
    document.querySelectorAll('.inbox-mode-tab').forEach(tab => {
      tab.addEventListener('click', () => {
        setHeardInputKind(tab.dataset.inboxKind || 'hebrew');
        const inp = document.getElementById('heardRawInput');
        if (inp) inp.focus();
      });
    });
    const closeHeardBtn = document.getElementById('closeHeardModalBtn');
    if (closeHeardBtn) closeHeardBtn.addEventListener('click', closeHeardModal);
    const heardBackdrop = document.getElementById('heardModalBackdrop');
    if (heardBackdrop) {
      heardBackdrop.addEventListener('click', e => {
        if (e.target.id === 'heardModalBackdrop') closeHeardModal();
      });
    }
    const heardForm = document.getElementById('heardCaptureForm');
    if (heardForm) {
      heardForm.addEventListener('submit', e => {
        e.preventDefault();
        const created = saveFormToHeardInbox();
        if (created.length) {
          showToast(`Saved ${created.length} word${created.length === 1 ? '' : 's'} to Word Inbox!`);
        }
      });
    }
    const heardDecodeInputBtn = document.getElementById('heardDecodeInputBtn');
    if (heardDecodeInputBtn) {
      heardDecodeInputBtn.addEventListener('click', async () => {
        const rawText = (document.getElementById('heardRawInput')?.value || '').trim();
        if (!hebrewAI || !hebrewAI.isAiConfigured(aiCfg)) {
          if (rawText) {
            saveFormToHeardInbox();
            showToast('Saved to Inbox! Add a free Gemini key in Settings to decode with AI.');
          } else {
            closeHeardModal();
            switchView('settings');
            const card = document.getElementById('aiDecoderCard');
            if (card) card.scrollIntoView({ behavior: 'smooth', block: 'center' });
          }
          return;
        }
        const created = rawText ? saveFormToHeardInbox() : [];
        const targets = created.length ? created : (state.heardInbox || []).slice(0, 12);
        if (!targets.length) {
          showToast('Type a word you heard or read first.');
          return;
        }
        await runHeardAiDecode(targets);
      });
    }
    const heardDecodeAllBtn = document.getElementById('heardDecodeAllBtn');
    if (heardDecodeAllBtn) {
      heardDecodeAllBtn.addEventListener('click', async () => {
        const targets = (state.heardInbox || []).slice(0, 12);
        if (!targets.length) return;
        await runHeardAiDecode(targets);
      });
    }
    const heardCopyAllBtn = document.getElementById('heardCopyAllBtn');
    if (heardCopyAllBtn) heardCopyAllBtn.addEventListener('click', copyHeardInboxToClipboard);
    const heardClearAllBtn = document.getElementById('heardClearAllBtn');
    if (heardClearAllBtn) {
      heardClearAllBtn.addEventListener('click', () => {
        const inbox = state.heardInbox || [];
        if (!inbox.length) return;
        if (!confirm(`Clear all ${inbox.length} word${inbox.length === 1 ? '' : 's'} from your Word Inbox?`)) return;
        if (!Array.isArray(state.deletedHeardIds)) state.deletedHeardIds = [];
        inbox.forEach(it => {
          if (!state.deletedHeardIds.includes(it.id)) state.deletedHeardIds.push(it.id);
        });
        state.heardInbox = [];
        heardState.results = [];
        saveState();
        updateHeardBadges();
        renderHeardModal();
        showToast('Cleared Word Inbox.');
      });
    }
    const heardAddSelectedBtn = document.getElementById('heardAddSelectedBtn');
    if (heardAddSelectedBtn) heardAddSelectedBtn.addEventListener('click', addSelectedDecodedWords);
    const heardDismissPreviewBtn = document.getElementById('heardDismissPreviewBtn');
    if (heardDismissPreviewBtn) {
      heardDismissPreviewBtn.addEventListener('click', () => {
        heardState.results = [];
        renderHeardModal();
      });
    }

    // Settings
    document.getElementById('goalMinusBtn').addEventListener('click', () => {
      state.settings.dailyGoal = Math.max(1, state.settings.dailyGoal - 1);
      saveState({ isSettings: true });
      renderSettingsView();
    });
    document.getElementById('goalPlusBtn').addEventListener('click', () => {
      state.settings.dailyGoal = Math.min(15, state.settings.dailyGoal + 1);
      saveState({ isSettings: true });
      renderSettingsView();
    });
    document.getElementById('settingNiqqud').addEventListener('change', e => {
      state.settings.showNiqqud = e.target.checked;
      saveState({ isSettings: true });
      syncHeaderToggles();
    });
    document.getElementById('settingTranslit').addEventListener('change', e => {
      state.settings.showTranslit = e.target.checked;
      saveState({ isSettings: true });
      syncHeaderToggles();
    });
    const fcDirSel = document.getElementById('settingFlashcardDir');
    if (fcDirSel) {
      fcDirSel.addEventListener('change', e => {
        state.settings.flashcardDirection = e.target.value;
        saveState({ isSettings: true });
      });
    }
    document.getElementById('settingQuizDir').addEventListener('change', e => {
      state.settings.quizDirection = e.target.value;
      saveState({ isSettings: true });
    });
    document.getElementById('settingDark').addEventListener('change', e => {
      state.settings.theme = e.target.checked ? 'dark' : 'light';
      saveState({ isSettings: true });
      syncHeaderToggles();
    });

    // GitHub Sync Controls
    const readSyncForm = () => {
      if (!ghSync) {
        showToast('Please refresh the page to finish updating the app.');
        return false;
      }
      const rawRepo = document.getElementById('ghRepoInput').value.trim();
      const parsed = ghSync.parseRepo(rawRepo);
      if (!parsed) {
        showToast('Enter repository as owner/repo (e.g. djm97/hebrew-vocab-progress).');
        return false;
      }
      const token = document.getElementById('ghTokenInput').value.trim();
      if (!token) {
        showToast('Paste your GitHub Personal Access Token first.');
        return false;
      }
      const branch = document.getElementById('ghBranchInput').value.trim() || 'main';
      const path = document.getElementById('ghPathInput').value.trim().replace(/^\/+/, '') || 'progress.json';
      const autoSync = document.getElementById('ghAutoSyncToggle').checked;

      const targetChanged =
        parsed.full !== syncCfg.repo ||
        branch !== syncCfg.branch ||
        path !== syncCfg.path;

      syncCfg = {
        ...syncCfg,
        repo: parsed.full,
        branch,
        path,
        token,
        autoSync,
        ...(targetChanged ? { lastSyncedSha: null, lastSyncedHash: null } : {}),
      };
      document.getElementById('ghRepoInput').value = parsed.full;
      ghSync.saveConfig(syncCfg);
      return true;
    };

    const tokenToggleBtn = document.getElementById('ghTokenToggleBtn');
    if (tokenToggleBtn) {
      tokenToggleBtn.addEventListener('click', () => {
        const inp = document.getElementById('ghTokenInput');
        const showing = inp.type === 'text';
        inp.type = showing ? 'password' : 'text';
        tokenToggleBtn.textContent = showing ? 'Show' : 'Hide';
      });
    }

    const autoSyncToggle = document.getElementById('ghAutoSyncToggle');
    if (autoSyncToggle) {
      autoSyncToggle.addEventListener('change', e => {
        syncCfg.autoSync = e.target.checked;
        if (ghSync) ghSync.saveConfig(syncCfg);
        if (syncCfg.autoSync && ghSync && ghSync.isConfigured(syncCfg) && syncCfg.pendingPush) {
          scheduleAutoSync(500);
        }
      });
    }

    const syncNowBtn = document.getElementById('ghSyncNowBtn');
    if (syncNowBtn) {
      syncNowBtn.addEventListener('click', async () => {
        const wasConnected = ghSync && ghSync.isConfigured(syncCfg);
        if (!readSyncForm()) return;
        await runGitHubSync({ mode: 'sync', silent: false, verifyFirst: !wasConnected });
      });
    }

    const pullBtn = document.getElementById('ghPullBtn');
    if (pullBtn) {
      pullBtn.addEventListener('click', async () => {
        if (!readSyncForm()) return;
        if (!confirm('Replace this device’s local progress with the copy currently saved on GitHub?')) return;
        await runGitHubSync({ mode: 'pull', silent: false });
      });
    }

    const pushBtn = document.getElementById('ghPushBtn');
    if (pushBtn) {
      pushBtn.addEventListener('click', async () => {
        if (!readSyncForm()) return;
        if (!confirm('Overwrite the GitHub progress file with this device’s current local data?')) return;
        await runGitHubSync({ mode: 'push', silent: false });
      });
    }

    const disconnectBtn = document.getElementById('ghDisconnectBtn');
    if (disconnectBtn) {
      disconnectBtn.addEventListener('click', () => {
        if (!confirm('Disconnect GitHub Sync on this device? Your local progress and GitHub repository will stay intact.')) return;
        if (syncRuntime.debounceTimer) {
          clearTimeout(syncRuntime.debounceTimer);
          syncRuntime.debounceTimer = null;
        }
        syncCfg = {
          ...syncCfg,
          token: '',
          lastSyncedAt: null,
          lastSyncedSha: null,
          lastSyncedHash: null,
          pendingPush: false,
        };
        syncRuntime.status = 'idle';
        syncRuntime.error = '';
        if (ghSync) ghSync.saveConfig(syncCfg);
        renderSyncSettings();
        showToast('Disconnected GitHub Sync.');
      });
    }

    // AI Word Decoder Settings Controls
    const aiKeyToggleBtn = document.getElementById('aiKeyToggleBtn');
    if (aiKeyToggleBtn) {
      aiKeyToggleBtn.addEventListener('click', () => {
        const inp = document.getElementById('aiKeyInput');
        const showing = inp.type === 'text';
        inp.type = showing ? 'password' : 'text';
        aiKeyToggleBtn.textContent = showing ? 'Show' : 'Hide';
      });
    }

    const aiModelSel = document.getElementById('aiModelSelect');
    if (aiModelSel) {
      aiModelSel.addEventListener('change', e => {
        aiCfg.model = e.target.value;
        if (hebrewAI) hebrewAI.saveAiConfig(aiCfg);
        renderAiSettings();
      });
    }

    const aiSaveTestBtn = document.getElementById('aiSaveTestBtn');
    if (aiSaveTestBtn) {
      aiSaveTestBtn.addEventListener('click', async () => {
        if (!hebrewAI) return;
        const apiKey = (document.getElementById('aiKeyInput')?.value || '').trim();
        const model = document.getElementById('aiModelSelect')?.value || 'gemini-helium';
        if (!apiKey) {
          showToast('Paste your Gemini API key first.');
          return;
        }
        aiSaveTestBtn.disabled = true;
        aiSaveTestBtn.textContent = 'Testing…';
        const statusText = document.getElementById('aiStatusText');
        const badge = document.getElementById('aiStatusBadge');
        try {
          await hebrewAI.testApiKey({ apiKey, model });
          aiCfg = { apiKey, model };
          hebrewAI.saveAiConfig(aiCfg);
          renderAiSettings();
          showToast(`Gemini key verified (${model})!`);
        } catch (err) {
          if (badge) {
            badge.className = 'status-badge status-error';
            badge.textContent = 'Error';
          }
          if (statusText) {
            statusText.textContent = err?.message || 'Could not verify API key.';
            statusText.classList.add('is-error');
          }
          showToast(err?.message || 'Could not verify Gemini API key.');
        } finally {
          aiSaveTestBtn.disabled = false;
          aiSaveTestBtn.textContent = 'Save & Test Key';
        }
      });
    }

    const aiRemoveKeyBtn = document.getElementById('aiRemoveKeyBtn');
    if (aiRemoveKeyBtn) {
      aiRemoveKeyBtn.addEventListener('click', () => {
        if (!confirm('Remove the saved Gemini API key from this browser?')) return;
        aiCfg = { ...aiCfg, apiKey: '' };
        if (hebrewAI) hebrewAI.saveAiConfig(aiCfg);
        renderAiSettings();
        showToast('Gemini API key removed.');
      });
    }

    // Export / Import
    document.getElementById('exportJsonBtn').addEventListener('click', () => {
      downloadFile(`shalosh-bayom-backup-${todayKey()}.json`, JSON.stringify(state, null, 2), 'application/json');
      showToast('Backup exported!');
    });
    document.getElementById('exportCsvBtn').addEventListener('click', exportCsv);
    document.getElementById('importJsonBtn').addEventListener('click', () => {
      document.getElementById('importFileInput').click();
    });
    document.getElementById('importFileInput').addEventListener('change', e => {
      const file = e.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const parsed = JSON.parse(String(reader.result));
          if (!Array.isArray(parsed.words) || !parsed.words.length) {
            showToast('Invalid backup file.');
            return;
          }
          state = normalizeState(parsed);
          saveState({ isSettings: true });
          syncHeaderToggles();
          renderSettingsView();
          showToast(`Imported ${state.words.length} words & progress!`);
        } catch {
          showToast('Could not read JSON file.');
        }
      };
      reader.readAsText(file);
      e.target.value = '';
    });

    // Resets
    document.getElementById('resetProgressBtn').addEventListener('click', () => {
      if (!confirm('Reset all spaced-repetition intervals, streak, and daily progress? Your custom words will be kept.')) return;
      state.srs = {};
      state.srsWrite = {};
      state.srsPronounce = {};
      state.activity = {};
      state.daily = { date: todayKey(), plannedIds: [], introducedIds: [] };
      saveState({ isReset: true });
      syncHeaderToggles();
      showToast('Review progress reset.');
    });

    document.getElementById('resetAllBtn').addEventListener('click', () => {
      if (!confirm('Reset EVERYTHING (progress, streak, and custom words) back to the original Google Doc import?')) return;
      state = defaultState();
      saveState({ isReset: true, isSettings: true });
      syncHeaderToggles();
      renderSettingsView();
      showToast('Restored default dataset.');
    });

    // Sync lifecycle events (pull on return, flush when backgrounded, sync on reconnect)
    document.addEventListener('visibilitychange', () => {
      if (!ghSync || !ghSync.isConfigured(syncCfg) || !syncCfg.autoSync) return;
      if (document.visibilityState === 'visible') {
        const stale = Date.now() - syncRuntime.lastPullCheck > 20 * 1000;
        if (navigator.onLine && (syncCfg.pendingPush || stale)) {
          runGitHubSync({ mode: 'sync', silent: true });
        }
      } else if (document.visibilityState === 'hidden') {
        if (navigator.onLine && syncCfg.pendingPush) {
          runGitHubSync({ mode: 'sync', silent: true });
        }
      }
    });

    window.addEventListener('online', () => {
      updateSyncUI();
      if (ghSync && ghSync.isConfigured(syncCfg) && syncCfg.autoSync) {
        const stale = Date.now() - syncRuntime.lastPullCheck > 20 * 1000;
        if (syncCfg.pendingPush || stale) {
          runGitHubSync({ mode: 'sync', silent: true });
        }
      }
    });

    window.addEventListener('offline', () => {
      updateSyncUI();
    });

    // Keyboard Shortcuts
    document.addEventListener('keydown', e => {
      const tag = (e.target && e.target.tagName) || '';
      const inInput = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
      if (inInput) return;

      if (e.key === 'Escape') {
        if (!document.getElementById('wordModalBackdrop').classList.contains('hidden')) {
          closeWordModal();
        } else if (!document.getElementById('heardModalBackdrop').classList.contains('hidden')) {
          closeHeardModal();
        } else if (activeView === 'study') {
          switchView('today');
        }
        return;
      }

      if (e.key === 'n' || e.key === 'N') {
        state.settings.showNiqqud = !state.settings.showNiqqud;
        saveState({ isSettings: true });
        syncHeaderToggles();
        rerenderActiveView();
        return;
      }
      if (e.key === 't' || e.key === 'T') {
        state.settings.showTranslit = !state.settings.showTranslit;
        saveState({ isSettings: true });
        syncHeaderToggles();
        rerenderActiveView();
        return;
      }

      const curItem = currentSessionItem();
      if (activeView !== 'study' || !curItem) return;
      const curMode = activeCardMode(curItem);

      if (e.key === 's' || e.key === 'S') {
        const speakBtn = document.querySelector('#studyStage [data-speak-he]');
        if (speakBtn) {
          e.preventDefault();
          speakBtn.click();
          return;
        }
      }

      if (curMode === 'flashcard') {
        if (e.key === ' ' || e.key === 'Enter') {
          e.preventDefault();
          if (!session.flipped) {
            session.flipped = true;
            renderStudyView();
          }
        } else if (session.flipped && ['1', '2', '3', '4'].includes(e.key)) {
          handleRateCard(Number(e.key));
        } else if ((e.key === 'h' || e.key === 'H') && !session.flipped) {
          session.showRootHint = !session.showRootHint;
          renderStudyView();
        }
      } else if (curMode === 'pronounce') {
        const ps = session.pronounceState;
        if (!ps || !ps.checked) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          handlePronounceConfirm(suggestedPronounceRating(ps));
        } else if (ps.result?.isCorrect && ['2', '3', '4'].includes(e.key)) {
          handlePronounceConfirm(Number(e.key));
        }
      } else if (curMode === 'write') {
        const ws = session.writeState;
        if (!ws || !ws.checked) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          handleWriteConfirm(suggestedWriteRating(ws));
        } else if (ws.result?.isCorrect && ['2', '3', '4'].includes(e.key)) {
          handleWriteConfirm(Number(e.key));
        }
      } else if (curMode === 'quiz') {
        const q = session.quizState;
        if (!q) return;
        if (!q.answered && ['1', '2', '3', '4'].includes(e.key)) {
          const opt = q.options[Number(e.key) - 1];
          if (opt) handleQuizAnswer(opt.id);
        } else if (q.answered && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault();
          advanceQuizNext();
        }
      }
    });
  }

  function rerenderActiveView() {
    if (activeView === 'today') renderTodayView();
    else if (activeView === 'study') renderStudyView();
    else if (activeView === 'library') renderLibraryView();
    else if (activeView === 'settings') renderSettingsView();
  }

  // ---------- Boot ----------
  populateCategoryDropdowns();
  wireEvents();
  syncHeaderToggles();
  renderTodayView();
  updateSyncUI();

  // Auto-pull latest progress from GitHub on open
  if (ghSync && ghSync.isConfigured(syncCfg) && syncCfg.autoSync && navigator.onLine) {
    runGitHubSync({ mode: 'sync', silent: true });
  }

  // Register offline service worker (HTTP/HTTPS only; skipped gracefully on file://)
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.protocol === 'http:')) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    });
  }
})();
