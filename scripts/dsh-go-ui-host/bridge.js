(() => {
  const channel = 'cloudcli-dsh-go-v1';
  let subscriber;
  let normalize;
  let nextRequest = 0;
  const requests = new Map();
  const allowedOrigin = window.location.origin;
  window.addEventListener('message', (event) => {
    if (event.origin !== allowedOrigin || event.source !== window.parent ||
        event.data?.channel !== channel) return;
    if (event.data?.type === 'reply-result' || event.data?.type === 'plugin-action-result') {
      const request = requests.get(event.data.requestId);
      if (request && event.data.type === request.resultType) request.finish(event.data.accepted === true);
      return;
    }
    if (event.data?.type === 'normalize') {
      const { requestId, payload } = event.data;
      if (!normalize || !Number.isSafeInteger(requestId) || typeof payload !== 'string' || payload.length > 262144) return;
      window.parent.postMessage({ channel, type: 'normalized', requestId, payload: normalize(payload) }, allowedOrigin);
      return;
    }
    if (event.data?.type !== 'view') return;
    const { payload } = event.data;
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return;
    subscriber?.(JSON.stringify(payload));
  });
  window.cloudcliDshInstallNormalizer = callback => { normalize = callback; };
  window.cloudcliDshSubscribe = (callback) => {
    subscriber = callback;
    window.parent.postMessage({ channel, type: 'ready' }, allowedOrigin);
  };
  function askParent(type, payload, timeoutMs) {
    return new Promise(resolve => {
      const requestId = ++nextRequest;
      const timeout = window.setTimeout(() => finish(false), timeoutMs);
      function finish(accepted) {
        window.clearTimeout(timeout);
        requests.delete(requestId);
        resolve(accepted);
      }
      requests.set(requestId, { resultType: type + '-result', finish });
      window.parent.postMessage({ channel, type, requestId, payload }, allowedOrigin);
    });
  }
  window.cloudcliDshReply = (text) => askParent('reply', text, 25_000);
  window.cloudcliDshPluginAction = (json) => askParent('plugin-action', JSON.parse(json), 65_000);
  window.cloudcliDshSignal = (type, json) => {
    window.parent.postMessage({ channel, type, payload: JSON.parse(json) }, allowedOrigin);
  };
})();
