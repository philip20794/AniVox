(() => {
  if (window.__ANIVOX_BRIDGE_INSTALLED__) {
    return;
  }
  window.__ANIVOX_BRIDGE_INSTALLED__ = true;

  const BRIDGE_URL = 'ws://127.0.0.1:17873';
  const PROTOCOL_VERSION = 1;
  const PLAYER_EVENTS = ['play', 'pause', 'seeking', 'seeked', 'ratechange', 'loadedmetadata'];
  const MAX_JSON_WALK_NODES = 2500;
  const VIDEO_POLL_MS = 150;
  const PAUSED_POLL_MS = 1000;
  const subtitleSelection = window.__ANIVOX_SUBTITLE_SELECTION__;

  let socket;
  let reconnectTimer;
  let messageQueue = [];
  let lastPlaybackKey = '';
  let lastRouteKey = '';
  let latestPlaybackInfo;
  let observedRouteEpisodeId = inferEpisodeIdFromUrl();
  let staleRouteMetadataKey = '';
  let lastTrustedPageMetadataKey = '';
  let routeMetadataReady = true;
  let metadataRefreshTimer;
  let currentVideo;
  let lastPeriodicPlayerStateAt = 0;
  const boundVideos = new WeakSet();

  hookFetch();
  hookXhr();
  connectBridge();
  startVideoObserver();
  startMetadataObserver();
  window.setInterval(sendPeriodicPlayerState, VIDEO_POLL_MS);

  function connectBridge() {
    if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) {
      return;
    }

    try {
      socket = new WebSocket(BRIDGE_URL);
    } catch {
      scheduleReconnect();
      return;
    }

    socket.addEventListener('open', () => {
      send('hello', {
        extension: 'anivox-crunchyroll-bridge',
        url: location.href
      });
      const pending = messageQueue;
      messageQueue = [];
      for (const item of pending) {
        rawSend(item);
      }
    });
    socket.addEventListener('close', scheduleReconnect);
    socket.addEventListener('error', scheduleReconnect);
  }

  function scheduleReconnect() {
    if (reconnectTimer) {
      return;
    }

    reconnectTimer = window.setTimeout(() => {
      reconnectTimer = undefined;
      connectBridge();
    }, 1000);
  }

  function send(type, payload, event) {
    const message = {
      version: PROTOCOL_VERSION,
      type,
      payload,
      sentAtMs: Date.now()
    };
    if (event) {
      message.event = event;
    }

    if (!socket || socket.readyState !== WebSocket.OPEN) {
      if (messageQueue.length >= 20) {
        messageQueue.shift();
      }
      messageQueue.push(message);
      connectBridge();
      return;
    }

    rawSend(message);
  }

  function rawSend(message) {
    try {
      socket.send(JSON.stringify(message));
    } catch {
      scheduleReconnect();
    }
  }

  function hookFetch() {
    const nativeFetch = window.fetch;
    if (typeof nativeFetch !== 'function') {
      return;
    }

    window.fetch = async function anivoxFetchHook(...args) {
      const requestEpisodeId = updateRouteContext();
      const response = await nativeFetch.apply(this, args);
      inspectFetchResponse(response, requestEpisodeId);
      return response;
    };
  }

  function inspectFetchResponse(response, requestEpisodeId) {
    try {
      const clone = response.clone();
      const contentType = clone.headers.get('content-type') || '';
      if (!contentType.toLowerCase().includes('json')) {
        return;
      }

      void clone.text().then((text) => inspectJsonText(text, requestEpisodeId)).catch(() => undefined);
    } catch {
      return;
    }
  }

  function hookXhr() {
    const NativeXhr = window.XMLHttpRequest;
    const nativeOpen = NativeXhr.prototype.open;
    const nativeSend = NativeXhr.prototype.send;

    NativeXhr.prototype.open = function anivoxXhrOpen(...args) {
      return nativeOpen.apply(this, args);
    };

    NativeXhr.prototype.send = function anivoxXhrSend(...args) {
      const requestEpisodeId = updateRouteContext();
      this.addEventListener('loadend', () => {
        try {
          if (this.responseType === 'json') {
            inspectJsonValue(this.response, requestEpisodeId);
            return;
          }
          if (this.responseType && this.responseType !== 'text') {
            return;
          }
          if (typeof this.responseText !== 'string' || this.responseText.length === 0) {
            return;
          }
          inspectJsonText(this.responseText, requestEpisodeId);
        } catch {
          return;
        }
      });

      return nativeSend.apply(this, args);
    };
  }

  function inspectJsonText(text, requestEpisodeId) {
    const trimmed = text.trim();
    if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) {
      return;
    }

    let json;
    try {
      json = JSON.parse(trimmed);
    } catch {
      return;
    }

    inspectJsonValue(json, requestEpisodeId);
  }

  function inspectJsonValue(json, requestEpisodeId) {
    const currentEpisodeId = updateRouteContext();
    // A fetch/XHR from the previous SPA route may complete after the user has
    // already opened the next episode. Never attach that old ASS response to
    // the new page metadata.
    if (requestEpisodeId && currentEpisodeId && requestEpisodeId !== currentEpisodeId) {
      return;
    }
    const playbackInfo = findCrunchyrollPlaybackInfo(json, requestEpisodeId);
    if (!playbackInfo) {
      return;
    }

    publishPlaybackInfo(playbackInfo);
  }

  function publishPlaybackInfo(playbackInfo) {
    const routeEpisodeId = updateRouteContext();
    if (routeEpisodeId && playbackInfo.episodeId && routeEpisodeId !== playbackInfo.episodeId) {
      return;
    }
    const episodeId = playbackInfo.episodeId || routeEpisodeId;
    const pageMetadata = readTrustedPageMetadata();
    const mergedPlaybackInfo = {
      ...playbackInfo,
      ...(episodeId ? { episodeId } : {}),
      ...(pageMetadata.seriesName ? { seriesName: pageMetadata.seriesName } : {}),
      ...(pageMetadata.episodeNumber ? { episodeNumber: pageMetadata.episodeNumber } : {}),
      ...(pageMetadata.episodeTitle ? { episodeTitle: pageMetadata.episodeTitle } : {})
    };
    // Keep the network identity separately from mutable DOM metadata. The
    // observer may enrich the same episode later, but cannot carry a title or
    // episode number into a different /watch/ route.
    latestPlaybackInfo = {
      ...playbackInfo,
      ...(episodeId ? { episodeId } : {})
    };
    // The anime profile cannot be chosen safely without a series identity.
    // Keep the captured subtitle response and publish it as soon as either the
    // response or the matching page DOM provides the series title.
    if (!mergedPlaybackInfo.seriesName) {
      return;
    }
    const key = [
      mergedPlaybackInfo.subtitleLanguage,
      mergedPlaybackInfo.subtitleFormat,
      mergedPlaybackInfo.subtitleUrl,
      (mergedPlaybackInfo.subtitleTracks || []).map((track) => `${track.language}:${track.url}`).join(','),
      mergedPlaybackInfo.seriesName || '',
      mergedPlaybackInfo.episodeNumber || '',
      mergedPlaybackInfo.episodeTitle || ''
    ].join('|');
    if (key === lastPlaybackKey) {
      return;
    }

    lastPlaybackKey = key;
    send('crunchyroll.playback-info', mergedPlaybackInfo);
  }

  function startMetadataObserver() {
    const start = () => {
      const target = document.documentElement || document.body;
      if (!target) {
        return;
      }

      const observer = new MutationObserver(() => {
        scheduleMetadataRefresh();
      });
      observer.observe(target, {
        childList: true,
        subtree: true,
        characterData: true
      });
      scheduleMetadataRefresh();
    };

    if (document.documentElement || document.body) {
      start();
    } else {
      document.addEventListener('DOMContentLoaded', start, { once: true });
    }
  }

  function scheduleMetadataRefresh() {
    if (metadataRefreshTimer) {
      return;
    }

    metadataRefreshTimer = window.setTimeout(() => {
      metadataRefreshTimer = undefined;
      updateRouteContext();
      publishRouteInfo();
      if (latestPlaybackInfo) {
        publishPlaybackInfo(latestPlaybackInfo);
      }
    }, 150);
  }

  function readPageMetadata() {
    const seriesName = readFirstElementText([
      '.erc-current-media-info [data-t="show-title-link"] h4',
      '[data-t="show-title-link"] h4',
      '[data-t="show-title-link"]'
    ]);
    const heading = readFirstElementText([
      '.erc-current-media-info h1.title',
      '.erc-current-media-info .title',
      'h1.title'
    ]);
    const episode = splitEpisodeHeading(heading);
    return {
      ...(seriesName ? { seriesName } : {}),
      ...(episode.episodeNumber ? { episodeNumber: episode.episodeNumber } : {}),
      ...(episode.episodeTitle ? { episodeTitle: episode.episodeTitle } : {})
    };
  }

  function pageMetadataKey(metadata) {
    return [metadata.seriesName || '', metadata.episodeNumber || '', metadata.episodeTitle || ''].join('|');
  }

  function readTrustedPageMetadata() {
    const metadata = readPageMetadata();
    const key = pageMetadataKey(metadata);
    if (!routeMetadataReady && key && key !== staleRouteMetadataKey) routeMetadataReady = true;
    if (!routeMetadataReady) return {};
    if (key) lastTrustedPageMetadataKey = key;
    return metadata;
  }

  function publishRouteInfo() {
    const episodeId = updateRouteContext();
    const metadata = readTrustedPageMetadata();
    if (!episodeId || !metadata.seriesName) return;
    const key = [episodeId, pageMetadataKey(metadata)].join('|');
    if (key === lastRouteKey) return;
    lastRouteKey = key;
    send('crunchyroll.route-info', {
      episodeId,
      seriesName: metadata.seriesName,
      ...(metadata.episodeNumber ? { episodeNumber: metadata.episodeNumber } : {}),
      ...(metadata.episodeTitle ? { episodeTitle: metadata.episodeTitle } : {})
    });
  }

  function readFirstElementText(selectors) {
    for (const selector of selectors) {
      const element = document.querySelector(selector);
      const text = element?.textContent?.replace(/\s+/g, ' ').trim();
      if (text) {
        return text;
      }
    }
    return undefined;
  }

  function splitEpisodeHeading(heading) {
    if (!heading) {
      return {};
    }

    const numbered = /^\s*(?:e(?:pisode)?\.?\s*)?(\d+(?:[.,]\d+)?)\s*[-–—:]\s*(.+?)\s*$/i.exec(heading);
    if (numbered) {
      return { episodeNumber: numbered[1], episodeTitle: numbered[2] };
    }

    const numberOnly = /^\s*e(?:pisode)?\.?\s*(\d+(?:[.,]\d+)?)\s*$/i.exec(heading);
    if (numberOnly) {
      return { episodeNumber: numberOnly[1] };
    }

    return { episodeTitle: heading };
  }

  function findCrunchyrollPlaybackInfo(root, requestEpisodeId) {
    // The /watch/ id captured when the request started is the only identity
    // guaranteed to belong to this subtitle response. A large Crunchyroll JSON
    // tree can contain ids for recommendations and neighbouring episodes.
    const episodeId = requestEpisodeId || findFirstStringByKeys(root, ['episodeId', 'episode_id']) || inferEpisodeIdFromUrl();
    const assetId = findFirstStringByKeys(root, ['assetId', 'asset_id', 'mediaId', 'media_id']);
    const audioLocale = findFirstStringByKeys(root, ['audioLocale', 'audio_locale']);
    const seriesName = findFirstStringByKeys(root, ['seriesTitle', 'series_title']);
    const episodeNumber = findFirstStringByKeys(root, ['episodeNumber', 'episode_number']);
    const episodeTitle = findFirstStringByKeys(root, ['episodeTitle', 'episode_title']);
    const queue = [root];
    let visited = 0;

    const resultFor = (subtitle) => ({
      ...(episodeId ? { episodeId } : {}),
      ...(assetId ? { assetId } : {}),
      ...(audioLocale ? { audioLocale } : {}),
      ...(seriesName ? { seriesName } : {}),
      ...(episodeNumber ? { episodeNumber } : {}),
      ...(episodeTitle ? { episodeTitle } : {}),
      subtitleLanguage: subtitle.language,
      subtitleFormat: subtitle.format,
      subtitleUrl: subtitle.url,
      subtitleTracks: selectedTracks
    });

    let selectedTracks = [];

    while (queue.length > 0 && visited < MAX_JSON_WALK_NODES) {
      const value = queue.shift();
      visited += 1;

      if (!isObject(value)) {
        continue;
      }

      const subtitles = value.subtitles;
      const selected = subtitleSelection?.selectAssSubtitles(subtitles);
      selectedTracks = selected?.all || [];
      if (selected?.german) return resultFor(selected.german);
      // A subtitle collection belongs to one playback object. Do not continue
      // into recommendations or neighbouring episodes after finding it.
      if (selected?.fallback) return resultFor(selected.fallback);

      for (const child of Object.values(value)) {
        if (isObject(child) || Array.isArray(child)) {
          queue.push(child);
        }
      }
    }

    return undefined;
  }

  function findFirstStringByKeys(root, keys) {
    const keySet = new Set(keys.map((key) => key.toLowerCase()));
    const queue = [root];
    let visited = 0;

    while (queue.length > 0 && visited < MAX_JSON_WALK_NODES) {
      const value = queue.shift();
      visited += 1;
      if (!isObject(value)) {
        continue;
      }

      for (const [key, child] of Object.entries(value)) {
        if (keySet.has(key.toLowerCase()) && typeof child === 'string' && child.length > 0) {
          return child;
        }
        if (isObject(child) || Array.isArray(child)) {
          queue.push(child);
        }
      }
    }

    return undefined;
  }

  function inferEpisodeIdFromUrl() {
    const match = /\/watch\/([A-Z0-9]+)/i.exec(location.pathname);
    return match ? match[1] : undefined;
  }

  function updateRouteContext() {
    const routeEpisodeId = inferEpisodeIdFromUrl();
    if (routeEpisodeId !== observedRouteEpisodeId) {
      staleRouteMetadataKey = lastTrustedPageMetadataKey;
      routeMetadataReady = false;
      observedRouteEpisodeId = routeEpisodeId;
      latestPlaybackInfo = undefined;
      lastPlaybackKey = '';
      lastRouteKey = '';
    }
    return routeEpisodeId;
  }

  function startVideoObserver() {
    bindBestVideo();
    const start = () => {
      const target = document.documentElement || document.body;
      if (!target) {
        return;
      }

      const observer = new MutationObserver(() => {
        bindBestVideo();
      });
      observer.observe(target, {
        childList: true,
        subtree: true
      });
    };

    if (document.documentElement || document.body) {
      start();
    } else {
      document.addEventListener('DOMContentLoaded', start, { once: true });
    }
  }

  function bindBestVideo() {
    const video = findBestVideo();
    if (!video) {
      return;
    }

    currentVideo = video;
    if (boundVideos.has(video)) {
      return;
    }

    boundVideos.add(video);
    for (const eventName of PLAYER_EVENTS) {
      video.addEventListener(eventName, () => {
        sendPlayerState(eventName);
      });
    }
    sendPlayerState('loadedmetadata');
  }

  function findBestVideo() {
    const videos = Array.from(document.querySelectorAll('video'));
    if (videos.length === 0) {
      return undefined;
    }

    return videos
      .map((video) => ({
        video,
        score: scoreVideo(video)
      }))
      .sort((left, right) => right.score - left.score)[0]?.video;
  }

  function scoreVideo(video) {
    const rect = video.getBoundingClientRect();
    const area = Math.max(0, rect.width) * Math.max(0, rect.height);
    const durationScore = Number.isFinite(video.duration) && video.duration > 0 ? 1_000_000 : 0;
    const currentSrcScore = video.currentSrc || video.src ? 100_000 : 0;
    const playingScore = video.paused ? 0 : 10_000;
    return area + durationScore + currentSrcScore + playingScore;
  }

  function sendPeriodicPlayerState() {
    bindBestVideo();
    if (!currentVideo) {
      return;
    }

    const now = Date.now();
    if (currentVideo.paused && now - lastPeriodicPlayerStateAt < PAUSED_POLL_MS) {
      return;
    }

    lastPeriodicPlayerStateAt = now;
    sendPlayerState('timeupdate');
  }

  function sendPlayerState(eventName) {
    const routeEpisodeId = updateRouteContext();
    const video = currentVideo || findBestVideo();
    if (!video) {
      return;
    }

    currentVideo = video;
    send(
      'player.state',
      {
        ...(routeEpisodeId ? { episodeId: routeEpisodeId } : {}),
        currentTime: finiteNumber(video.currentTime, 0),
        paused: video.paused,
        playbackRate: finiteNumber(video.playbackRate, 1),
        duration: finiteNumber(video.duration, 0)
      },
      eventName
    );
  }

  function finiteNumber(value, fallback) {
    return Number.isFinite(value) ? value : fallback;
  }

  function isObject(value) {
    return typeof value === 'object' && value !== null;
  }
})();
