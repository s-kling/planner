async function call(method, url, body) {
    const res = await fetch('/api' + url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && !url.startsWith('/auth/')) {
        window.dispatchEvent(new Event('auth-required'));
        throw new Error('Please log in');
    } // session ended
    if (!res.ok) throw new Error(data.error || 'Request failed');
    return data;
}
export const api = {
    get: (u) => call('GET', u),
    post: (u, b) => call('POST', u, b || {}),
    put: (u, b) => call('PUT', u, b),
    del: (u) => call('DELETE', u),
};
