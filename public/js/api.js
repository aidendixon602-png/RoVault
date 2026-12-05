/* Client for the local server API. */

class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

async function call(path, { method = 'GET', body } = {}) {
  let res;
  try {
    res = await fetch(path, {
      method,
      headers: {
        'X-RAM-Token': window.RAM_TOKEN || '',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError('Cannot reach the local server — is it still running?', 0);
  }
  let data = null;
  try { data = await res.json(); } catch { /* ignore */ }
  if (!res.ok) {
    throw new ApiError(data?.error || `Request failed (${res.status})`, res.status);
  }
  return data;
}

export const health = () => call('/api/health');

export const authenticate = (cookie) => call('/api/auth', { method: 'POST', body: { cookie } });

export const lookupUsernames = (usernames) => call('/api/lookup', { method: 'POST', body: { usernames } });

export const getUser = (id) => call(`/api/user/${id}`);

export const getAvatars = (ids) =>
  call(`/api/avatars?userIds=${ids.map(encodeURIComponent).join(',')}`);

export const getPlace = (placeId) => call(`/api/place/${placeId}`);

export const getServers = ({ placeId, cursor = '', limit = 50, sortOrder = 'Asc' }) =>
  call(
    `/api/servers?placeId=${encodeURIComponent(placeId)}&limit=${limit}&sortOrder=${sortOrder}` +
      (cursor ? `&cursor=${encodeURIComponent(cursor)}` : '')
  );

export const getPresence = (cookie, userIds) =>
  call('/api/presence', { method: 'POST', body: { cookie, userIds } });

export const accountInfo = (cookie, userId) =>
  call('/api/account-info', { method: 'POST', body: { cookie, userId } });

export const getTicket = ({ cookie, placeId, jobId, linkCode, accessCode }) =>
  call('/api/ticket', {
    method: 'POST',
    body: { cookie, placeId, jobId: jobId || null, linkCode: linkCode || null, accessCode: accessCode || null },
  });

export const notifyDiscord = (url, embed) =>
  call('/api/notify', { method: 'POST', body: { url, embed } });
