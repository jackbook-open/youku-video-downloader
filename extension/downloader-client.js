(function initDownloaderClient(globalScope) {
  const DOWNLOADER_BASE_URL = 'http://127.0.0.1:9210';

  async function request(path, options = {}) {
    const response = await fetch(`${DOWNLOADER_BASE_URL}${path}`, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        ...(options.headers || {}),
      },
    });
    const text = await response.text();
    const body = text ? JSON.parse(text) : null;
    if (!response.ok) {
      const message = body?.error || `HTTP ${response.status}`;
      const error = new Error(message);
      error.status = response.status;
      error.code = body?.code;
      error.body = body;
      throw error;
    }
    return body;
  }

  globalScope.DownloaderClient = {
    async getStatus() {
      return request('/status');
    },

    async getConfig() {
      return request('/config');
    },

    async updateConfig(patch) {
      return request('/config', {
        method: 'PUT',
        body: JSON.stringify(patch),
      });
    },

    async validateOutputDir(outputDir) {
      return request('/config/validate-output-dir', {
        method: 'POST',
        body: JSON.stringify({ outputDir }),
      });
    },

    async submitTask(params) {
      return request('/tasks', {
        method: 'POST',
        body: JSON.stringify(params),
      });
    },

    async getTasks() {
      return request('/tasks?status=all&limit=20');
    },

    async cancelTask(taskId) {
      return request(`/tasks/${encodeURIComponent(taskId)}`, {
        method: 'DELETE',
      });
    },

    async openTaskPath(taskId, target) {
      return request(`/tasks/${encodeURIComponent(taskId)}/open`, {
        method: 'POST',
        body: JSON.stringify({ target }),
      });
    },
  };
})(globalThis);
