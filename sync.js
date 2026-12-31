(() => {
  'use strict';

  const SYNC_CONFIG_KEY = 'shalosh_bayom_gh_sync_v1';
  const DEFAULT_CONFIG = {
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

  // ---------- UTF-8 Safe Base64 (supports Hebrew + Niqqud) ----------
  function utf8ToBase64(str) {
    if (typeof TextEncoder !== 'undefined' && typeof btoa === 'function') {
      const bytes = new TextEncoder().encode(str);
      let bin = '';
      const chunk = 0x8000;
      for (let i = 0; i < bytes.length; i += chunk) {
        bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
      }
      return btoa(bin);
    }
    if (typeof Buffer !== 'undefined') {
      return Buffer.from(str, 'utf8').toString('base64');
    }
    throw new Error('Base64 encoding is not supported in this environment.');
  }

  function base64ToUtf8(b64) {
    const clean = String(b64 || '').replace(/\s+/g, '');
    if (typeof TextDecoder !== 'undefined' && typeof atob === 'function') {
      const bin = atob(clean);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) {
        bytes[i] = bin.charCodeAt(i);
      }
      return new TextDecoder().decode(bytes);
    }
    if (typeof Buffer !== 'undefined') {
      return Buffer.from(clean, 'base64').toString('utf8');
    }
    throw new Error('Base64 decoding is not supported in this environment.');
  }

  // Fast deterministic 32-bit hash for change detection
  function hashString(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(16);
  }

  function serializeForSync(state) {
    return JSON.stringify(state, null, 2);
  }

  function contentHash(state) {
    // Hash meaningful state fields so metadata-only tweaks don't trigger extra pushes
    const payload = {
      version: state.version || 1,
      words: state.words || [],
      srs: state.srs || {},
      srsWrite: state.srsWrite || {},
      srsPronounce: state.srsPronounce || {},
      deletedIds: state.deletedIds || [],
      customCategories: state.customCategories || [],
      heardInbox: state.heardInbox || [],
      deletedHeardIds: state.deletedHeardIds || [],
      settings: state.settings || {},
      ui: state.ui || {},
      daily: state.daily || {},
      activity: state.activity || {},
      resetAt: state.resetAt || 0,
    };
    return hashString(JSON.stringify(payload));
  }

  // ---------- Config Persistence ----------
  function parseRepo(repoStr) {
    const cleaned = String(repoStr || '')
      .trim()
      .replace(/^https?:\/\/github\.com\//i, '')
      .replace(/\.git$/i, '')
      .replace(/^\/+|\/+$/g, '');
    const parts = cleaned.split('/').filter(Boolean);
    if (parts.length !== 2) return null;
    return { owner: parts[0], repo: parts[1], full: `${parts[0]}/${parts[1]}` };
  }

  function loadConfig(storage = (typeof localStorage !== 'undefined' ? localStorage : null)) {
    if (!storage) return { ...DEFAULT_CONFIG };
    try {
      const raw = storage.getItem(SYNC_CONFIG_KEY);
      if (!raw) return { ...DEFAULT_CONFIG };
      const parsed = JSON.parse(raw);
      return { ...DEFAULT_CONFIG, ...parsed };
    } catch {
      return { ...DEFAULT_CONFIG };
    }
  }

  function saveConfig(cfg, storage = (typeof localStorage !== 'undefined' ? localStorage : null)) {
    if (!storage) return;
    try {
      storage.setItem(SYNC_CONFIG_KEY, JSON.stringify(cfg));
    } catch {
      // Ignore storage quota errors
    }
  }

  function isConfigured(cfg) {
    return !!(cfg && cfg.token && cfg.token.trim() && parseRepo(cfg.repo));
  }

  // ---------- Smart State Merge (Offline-safe) ----------
  function wordSignature(w) {
    return JSON.stringify({
      hebrew: w.hebrew || '',
      transliteration: w.transliteration || '',
      english: w.english || '',
      category: w.category || '',
      source: w.source || '',
      root: w.root || null,
      pos: w.pos || '',
      note: w.note || '',
      exampleHe: w.exampleHe || '',
      exampleEn: w.exampleEn || '',
    });
  }

  function mergeStates(local, remote, defaultWords = []) {
    if (!remote || !Array.isArray(remote.words)) return local;
    if (!local || !Array.isArray(local.words)) return remote;

    const localUpdated = local.updatedAt || 0;
    const remoteUpdated = remote.updatedAt || 0;
    const localReset = local.resetAt || 0;
    const remoteReset = remote.resetAt || 0;

    // If one side performed an explicit reset more recently than the other side's latest update,
    // respect the reset rather than resurrecting cleared progress.
    if (localReset > remoteUpdated && localReset >= remoteReset) {
      return { ...local, updatedAt: Math.max(localUpdated, localReset) };
    }
    if (remoteReset > localUpdated && remoteReset > localReset) {
      return { ...remote, updatedAt: Math.max(remoteUpdated, remoteReset) };
    }

    // 1. Deleted IDs: union
    const deletedSet = new Set([
      ...(Array.isArray(local.deletedIds) ? local.deletedIds : []),
      ...(Array.isArray(remote.deletedIds) ? remote.deletedIds : []),
    ]);

    // 2. Words: merge custom words & edits, respecting deletedSet
    const defaultById = new Map((defaultWords || []).map(w => [w.id, w]));
    const localById = new Map(local.words.map(w => [w.id, w]));
    const remoteById = new Map(remote.words.map(w => [w.id, w]));

    const chooseWord = (lw, rw) => {
      if (!lw) return rw;
      if (!rw) return lw;
      const lTime = lw.updatedAt || lw.addedAt || 0;
      const rTime = rw.updatedAt || rw.addedAt || 0;
      if (lTime !== rTime) return lTime > rTime ? lw : rw;

      // Tie-breaker when timestamps are absent: prefer whichever diverges from default vocab
      const def = defaultById.get(lw.id);
      if (def) {
        const defSig = wordSignature(def);
        const lChanged = wordSignature(lw) !== defSig;
        const rChanged = wordSignature(rw) !== defSig;
        if (lChanged && !rChanged) return lw;
        if (rChanged && !lChanged) return rw;
      }
      return remoteUpdated >= localUpdated ? rw : lw;
    };

    const mergedWords = [];
    const seen = new Set();

    // First include new custom words from remote (added at top) if not in local
    for (const rw of remote.words) {
      if (deletedSet.has(rw.id) || seen.has(rw.id)) continue;
      if (!localById.has(rw.id) && !defaultById.has(rw.id)) {
        mergedWords.push({ ...rw });
        seen.add(rw.id);
      }
    }

    // Preserve local ordering for words present locally
    for (const lw of local.words) {
      if (deletedSet.has(lw.id) || seen.has(lw.id)) continue;
      const picked = chooseWord(lw, remoteById.get(lw.id));
      mergedWords.push({ ...picked });
      seen.add(lw.id);
    }

    // Include any remaining words from remote (e.g., default words not yet in local)
    for (const rw of remote.words) {
      if (deletedSet.has(rw.id) || seen.has(rw.id)) continue;
      mergedWords.push({ ...rw });
      seen.add(rw.id);
    }

    // Auto-merge any brand-new INITIAL_VOCAB defaults that aren't deleted
    for (const def of (defaultWords || [])) {
      if (deletedSet.has(def.id) || seen.has(def.id)) continue;
      mergedWords.push({ ...def });
      seen.add(def.id);
    }

    // Migrate legacy categories ('General & Song' -> General/Song, 'Sifsei Chaim' -> Sefarim)
    for (const w of mergedWords) {
      if (w.category === 'General & Song') {
        const def = defaultById.get(w.id);
        w.category = def ? def.category : 'General';
        if (def && w.source === 'Song / Context') w.source = def.source;
      } else if (w.category === 'Sifsei Chaim') {
        const def = defaultById.get(w.id);
        w.category = 'Sefarim';
        if (def && w.source === 'Ashrei (Mincha)') w.source = def.source;
        else if (!w.source || w.source === 'Ashrei (Mincha)') w.source = 'Sifsei Chaim';
      }
    }

    const validWordIds = new Set(mergedWords.map(w => w.id));

    // 3. SRS (HE→EN reading & EN→HE writing): per-word latest lastReviewed wins
    const mergeSrsMaps = (localMap, remoteMap) => {
      const out = {};
      const lMap = localMap || {};
      const rMap = remoteMap || {};
      const allIds = new Set([...Object.keys(lMap), ...Object.keys(rMap)]);
      for (const id of allIds) {
        if (!validWordIds.has(id)) continue;
        const lr = lMap[id];
        const rr = rMap[id];
        if (!lr) {
          out[id] = { ...rr };
        } else if (!rr) {
          out[id] = { ...lr };
        } else {
          const lRev = lr.lastReviewed || 0;
          const rRev = rr.lastReviewed || 0;
          if (lRev !== rRev) {
            out[id] = lRev > rRev ? { ...lr } : { ...rr };
          } else if ((lr.reps || 0) !== (rr.reps || 0)) {
            out[id] = (lr.reps || 0) > (rr.reps || 0) ? { ...lr } : { ...rr };
          } else {
            out[id] = (lr.interval || 0) >= (rr.interval || 0) ? { ...lr } : { ...rr };
          }
        }
      }
      return out;
    };

    const mergedSrs = mergeSrsMaps(local.srs, remote.srs);
    const mergedSrsWrite = mergeSrsMaps(local.srsWrite, remote.srsWrite);
    const mergedSrsPronounce = mergeSrsMaps(local.srsPronounce, remote.srsPronounce);

    // 4. Activity: union of dates, max reviews & newWords per day
    const mergedActivity = {};
    const localAct = local.activity || {};
    const remoteAct = remote.activity || {};
    const allDates = new Set([...Object.keys(localAct), ...Object.keys(remoteAct)]);
    for (const d of allDates) {
      const la = localAct[d] || { reviews: 0, newWords: 0 };
      const ra = remoteAct[d] || { reviews: 0, newWords: 0 };
      mergedActivity[d] = {
        reviews: Math.max(la.reviews || 0, ra.reviews || 0),
        newWords: Math.max(la.newWords || 0, ra.newWords || 0),
      };
    }

    // 5. Daily queue
    const lDaily = local.daily || { date: '', plannedIds: [], introducedIds: [] };
    const rDaily = remote.daily || { date: '', plannedIds: [], introducedIds: [] };
    const isEligiblePlanned = (id, date, introducedSet) => {
      if (!validWordIds.has(id)) return false;
      if (introducedSet.has(id)) return true;
      const rec = mergedSrs[id];
      const recW = mergedSrsWrite[id];
      const recP = mergedSrsPronounce[id];
      // Don't keep words as unstarted planned if they were already reviewed on an earlier day
      if (rec && rec.lastReviewed && rec.introducedOn !== date) return false;
      if (recW && recW.lastReviewed && recW.introducedOn !== date) return false;
      if (recP && recP.lastReviewed && recP.introducedOn !== date) return false;
      return true;
    };
    let mergedDaily;
    if ((lDaily.date || '') > (rDaily.date || '')) {
      const date = lDaily.date;
      const intro = new Set((lDaily.introducedIds || []).filter(id => validWordIds.has(id)));
      mergedDaily = {
        date,
        plannedIds: (lDaily.plannedIds || []).filter(id => isEligiblePlanned(id, date, intro)),
        introducedIds: [...intro],
      };
    } else if ((rDaily.date || '') > (lDaily.date || '')) {
      const date = rDaily.date;
      const intro = new Set((rDaily.introducedIds || []).filter(id => validWordIds.has(id)));
      mergedDaily = {
        date,
        plannedIds: (rDaily.plannedIds || []).filter(id => isEligiblePlanned(id, date, intro)),
        introducedIds: [...intro],
      };
    } else {
      const date = lDaily.date || rDaily.date || '';
      const introducedSet = new Set([
        ...(lDaily.introducedIds || []),
        ...(rDaily.introducedIds || []),
      ].filter(id => validWordIds.has(id)));

      // Also include any word whose merged SRS says it was introduced on this date
      if (date) {
        for (const [id, rec] of Object.entries(mergedSrs)) {
          if (rec && rec.introducedOn === date && validWordIds.has(id)) {
            introducedSet.add(id);
          }
        }
        for (const [id, rec] of Object.entries(mergedSrsWrite)) {
          if (rec && rec.introducedOn === date && validWordIds.has(id)) {
            introducedSet.add(id);
          }
        }
        for (const [id, rec] of Object.entries(mergedSrsPronounce)) {
          if (rec && rec.introducedOn === date && validWordIds.has(id)) {
            introducedSet.add(id);
          }
        }
      }

      const newerPlanned = remoteUpdated >= localUpdated
        ? (rDaily.plannedIds || [])
        : (lDaily.plannedIds || []);
      const olderPlanned = remoteUpdated >= localUpdated
        ? (lDaily.plannedIds || [])
        : (rDaily.plannedIds || []);

      const primaryPlanned = (newerPlanned.length ? newerPlanned : olderPlanned)
        .filter(id => isEligiblePlanned(id, date, introducedSet));
      const plannedSet = new Set([...introducedSet, ...primaryPlanned]);

      mergedDaily = {
        date,
        plannedIds: [...plannedSet],
        introducedIds: [...introducedSet],
      };
    }

    // 6. Settings & UI: pick from side with newer settingsUpdatedAt (fallback to updatedAt)
    const lSetTime = local.settingsUpdatedAt || localUpdated;
    const rSetTime = remote.settingsUpdatedAt || remoteUpdated;
    const useRemoteSettings = rSetTime > lSetTime;

    const mergedSettings = {
      ...(useRemoteSettings ? local.settings : remote.settings),
      ...(useRemoteSettings ? remote.settings : local.settings),
    };
    const mergedUi = {
      ...(useRemoteSettings ? local.ui : remote.ui),
      ...(useRemoteSettings ? remote.ui : local.ui),
    };
    if (mergedUi.selectedCategory === 'General & Song') mergedUi.selectedCategory = 'all';
    if (mergedUi.selectedCategory === 'Sifsei Chaim') mergedUi.selectedCategory = 'Sefarim';

    // 7. Custom Categories: union by id
    const customCatMap = new Map();
    for (const c of [...(Array.isArray(remote.customCategories) ? remote.customCategories : []), ...(Array.isArray(local.customCategories) ? local.customCategories : [])]) {
      if (c && c.id && c.label && c.id !== 'General & Song' && c.id !== 'Sifsei Chaim') {
        customCatMap.set(c.id, { ...c });
      }
    }
    const mergedCustomCategories = [...customCatMap.values()];

    // 8. Heard Words Inbox: union by ID, respecting deletedHeardIds tombstones
    const deletedHeardSet = new Set([
      ...(Array.isArray(local.deletedHeardIds) ? local.deletedHeardIds : []),
      ...(Array.isArray(remote.deletedHeardIds) ? remote.deletedHeardIds : []),
    ]);
    const heardById = new Map();
    for (const item of [...(Array.isArray(remote.heardInbox) ? remote.heardInbox : []), ...(Array.isArray(local.heardInbox) ? local.heardInbox : [])]) {
      if (!item || !item.id || deletedHeardSet.has(item.id)) continue;
      const existing = heardById.get(item.id);
      if (!existing || (item.createdAt || 0) >= (existing.createdAt || 0)) {
        const copy = { ...item };
        if (copy.category === 'General & Song') copy.category = 'General';
        if (copy.category === 'Sifsei Chaim') {
          copy.category = 'Sefarim';
          if (!copy.source) copy.source = 'Sifsei Chaim';
        }
        heardById.set(item.id, copy);
      }
    }
    const mergedHeardInbox = [...heardById.values()].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));

    return {
      version: Math.max(local.version || 1, remote.version || 1),
      words: mergedWords,
      srs: mergedSrs,
      srsWrite: mergedSrsWrite,
      srsPronounce: mergedSrsPronounce,
      deletedIds: [...deletedSet],
      customCategories: mergedCustomCategories,
      heardInbox: mergedHeardInbox,
      deletedHeardIds: [...deletedHeardSet],
      settings: mergedSettings,
      ui: mergedUi,
      daily: mergedDaily,
      activity: mergedActivity,
      updatedAt: Math.max(localUpdated, remoteUpdated),
      settingsUpdatedAt: Math.max(lSetTime, rSetTime),
      resetAt: Math.max(localReset, remoteReset),
    };
  }

  // ---------- GitHub REST API Client ----------
  function encodeRepoPath(pathStr) {
    return String(pathStr || 'progress.json')
      .replace(/^\/+/, '')
      .split('/')
      .map(encodeURIComponent)
      .join('/');
  }

  function apiHeaders(token, includeJson = false) {
    const h = {
      Authorization: `Bearer ${token.trim()}`,
      Accept: 'application/vnd.github+json',
    };
    if (includeJson) h['Content-Type'] = 'application/json';
    return h;
  }

  async function parseApiError(res) {
    let detail = '';
    try {
      const data = await res.json();
      detail = data && data.message ? data.message : '';
    } catch {
      // ignore
    }
    if (res.status === 401) {
      return 'Invalid or expired GitHub token (401). Check your Personal Access Token.';
    }
    if (res.status === 403) {
      return `Permission denied (403)${detail ? `: ${detail}` : '. Ensure token has Contents: Read & write.'}`;
    }
    if (res.status === 404) {
      return `Repository or branch not found (404)${detail ? `: ${detail}` : ''}`;
    }
    if (res.status === 409) {
      return 'Conflict (409): remote file changed concurrently.';
    }
    return `GitHub error (${res.status})${detail ? `: ${detail}` : ''}`;
  }

  async function verifyRepoAccess(cfg, fetchFn = fetch) {
    const parsed = parseRepo(cfg.repo);
    if (!parsed) throw new Error('Enter repository as owner/repo (e.g. djm97/hebrew-vocab-progress).');
    if (!cfg.token || !cfg.token.trim()) throw new Error('Enter a GitHub Personal Access Token.');

    const res = await fetchFn(`https://api.github.com/repos/${parsed.owner}/${parsed.repo}`, {
      method: 'GET',
      cache: 'no-store',
      headers: apiHeaders(cfg.token),
    });

    if (!res.ok) {
      const err = new Error(await parseApiError(res));
      err.status = res.status;
      throw err;
    }

    const repoData = await res.json();
    return {
      fullName: repoData.full_name,
      isPrivate: !!repoData.private,
      defaultBranch: repoData.default_branch || 'main',
    };
  }

  async function fetchRemoteFile(cfg, fetchFn = fetch) {
    const parsed = parseRepo(cfg.repo);
    if (!parsed) throw new Error('Invalid repository name.');
    const branch = (cfg.branch || 'main').trim();
    const path = encodeRepoPath(cfg.path || 'progress.json');
    const url = `https://api.github.com/repos/${parsed.owner}/${parsed.repo}/contents/${path}?ref=${encodeURIComponent(branch)}`;

    const res = await fetchFn(url, {
      method: 'GET',
      cache: 'no-store',
      headers: apiHeaders(cfg.token),
    });

    if (res.status === 404) {
      return { exists: false, sha: null, state: null };
    }

    if (!res.ok) {
      const err = new Error(await parseApiError(res));
      err.status = res.status;
      throw err;
    }

    const data = await res.json();
    let base64Content = data.content;

    // Fallback to Git Blobs API if file exceeds 1MB inline contents limit
    if (!base64Content && data.sha) {
      const blobRes = await fetchFn(
        `https://api.github.com/repos/${parsed.owner}/${parsed.repo}/git/blobs/${data.sha}`,
        {
          method: 'GET',
          cache: 'no-store',
          headers: apiHeaders(cfg.token),
        }
      );
      if (!blobRes.ok) {
        const err = new Error(await parseApiError(blobRes));
        err.status = blobRes.status;
        throw err;
      }
      const blobData = await blobRes.json();
      base64Content = blobData.content;
    }

    const jsonText = base64ToUtf8(base64Content || '');
    const remoteState = JSON.parse(jsonText);
    return { exists: true, sha: data.sha, state: remoteState };
  }

  async function putRemoteFile(cfg, stateObj, sha, message, fetchFn = fetch) {
    const parsed = parseRepo(cfg.repo);
    if (!parsed) throw new Error('Invalid repository name.');
    const branch = (cfg.branch || 'main').trim();
    const path = encodeRepoPath(cfg.path || 'progress.json');
    const url = `https://api.github.com/repos/${parsed.owner}/${parsed.repo}/contents/${path}`;

    const contentText = serializeForSync(stateObj);
    const body = {
      message: message || `Sync progress (${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC)`,
      content: utf8ToBase64(contentText),
      branch,
    };
    if (sha) body.sha = sha;

    const res = await fetchFn(url, {
      method: 'PUT',
      cache: 'no-store',
      headers: apiHeaders(cfg.token, true),
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const err = new Error(await parseApiError(res));
      err.status = res.status;
      throw err;
    }

    const data = await res.json();
    return {
      sha: data?.content?.sha || null,
      commitUrl: data?.commit?.html_url || null,
    };
  }

  /**
   * High-level two-way sync with automatic 409 conflict retry:
   * - mode: 'sync' (pull -> merge -> push if needed) | 'pull' (pull -> overwrite local) | 'push' (push local, retrying with current sha)
   */
  async function syncWithRemote({ cfg, localState, defaultWords = [], mode = 'sync', fetchFn = fetch }) {
    const maxAttempts = 3;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const remote = await fetchRemoteFile(cfg, fetchFn);

      if (mode === 'pull') {
        if (!remote.exists || !remote.state) {
          throw new Error(`No ${cfg.path || 'progress.json'} found in ${cfg.repo} yet. Push first to create it.`);
        }
        return {
          action: 'pulled',
          state: remote.state,
          sha: remote.sha,
          hash: contentHash(remote.state),
          changedLocal: contentHash(remote.state) !== contentHash(localState),
          pushed: false,
        };
      }

      if (mode === 'push') {
        const toPush = { ...localState, updatedAt: Math.max(localState.updatedAt || 0, Date.now()) };
        try {
          const putRes = await putRemoteFile(cfg, toPush, remote.sha, undefined, fetchFn);
          return {
            action: 'pushed',
            state: toPush,
            sha: putRes.sha,
            hash: contentHash(toPush),
            changedLocal: false,
            pushed: true,
          };
        } catch (err) {
          if ((err.status === 409 || err.status === 422) && attempt < maxAttempts) {
            continue;
          }
          throw err;
        }
      }

      // Default mode === 'sync' (two-way merge)
      const localHash = contentHash(localState);

      if (!remote.exists || !remote.state) {
        // Initialize remote file with current local state
        const toPush = { ...localState, updatedAt: localState.updatedAt || Date.now() };
        try {
          const putRes = await putRemoteFile(cfg, toPush, null, 'Initial Hebrew vocab progress backup', fetchFn);
          return {
            action: 'initialized',
            state: toPush,
            sha: putRes.sha,
            hash: contentHash(toPush),
            changedLocal: false,
            pushed: true,
          };
        } catch (err) {
          if ((err.status === 409 || err.status === 422) && attempt < maxAttempts) {
            continue;
          }
          throw err;
        }
      }

      const remoteHash = contentHash(remote.state);

      // Already identical -> no-op!
      if (localHash === remoteHash) {
        return {
          action: 'up-to-date',
          state: localState,
          sha: remote.sha,
          hash: remoteHash,
          changedLocal: false,
          pushed: false,
        };
      }

      const merged = mergeStates(localState, remote.state, defaultWords);
      const mergedHash = contentHash(merged);
      const changedLocal = mergedHash !== localHash;

      // If merged equals remote (e.g. fresh device pulling phone's progress), no need to commit!
      if (mergedHash === remoteHash) {
        return {
          action: 'pulled',
          state: merged,
          sha: remote.sha,
          hash: mergedHash,
          changedLocal,
          pushed: false,
        };
      }

      // Otherwise push merged state to GitHub
      try {
        const putRes = await putRemoteFile(cfg, merged, remote.sha, undefined, fetchFn);
        return {
          action: changedLocal ? 'merged' : 'pushed',
          state: merged,
          sha: putRes.sha,
          hash: mergedHash,
          changedLocal,
          pushed: true,
        };
      } catch (err) {
        if ((err.status === 409 || err.status === 422) && attempt < maxAttempts) {
          localState = merged;
          continue;
        }
        throw err;
      }
    }

    throw new Error('Sync conflict persisted after retries. Please try Sync Now again.');
  }

  const api = {
    SYNC_CONFIG_KEY,
    DEFAULT_CONFIG,
    utf8ToBase64,
    base64ToUtf8,
    contentHash,
    parseRepo,
    loadConfig,
    saveConfig,
    isConfigured,
    mergeStates,
    verifyRepoAccess,
    fetchRemoteFile,
    putRemoteFile,
    syncWithRemote,
  };

  if (typeof window !== 'undefined') {
    window.GitHubSync = api;
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})();
