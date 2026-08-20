const API_VERSION = "2022-11-28";

export class GithubApiError extends Error {
  constructor(message, status = 0) {
    super(message);
    this.name = "GithubApiError";
    this.status = status;
  }
}

export class GithubAuthError extends GithubApiError {
  constructor(message = "GitHub authentication failed") {
    super(message, 401);
    this.name = "GithubAuthError";
  }
}

export function isConflictError(error) {
  return error instanceof GithubApiError && (error.status === 409 || error.status === 422);
}

function encodePath(path) {
  return path.split("/").map(encodeURIComponent).join("/");
}

function decodeBase64Utf8(value) {
  const compact = value.replace(/\s/g, "");
  const binary = atob(compact);
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

function encodeBase64Utf8(value) {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

export class GithubApi {
  constructor({ owner, repo, token, fetchImpl = globalThis.fetch }) {
    this.owner = owner;
    this.repo = repo;
    this.token = token;
    this.fetch = fetchImpl.bind(globalThis);
    this.baseUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  }

  async request(url, options = {}, allowNotFound = false) {
    let response;
    try {
      response = await this.fetch(url, {
        ...options,
        cache: "no-store",
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${this.token}`,
          "X-GitHub-Api-Version": API_VERSION,
          ...(options.headers || {}),
        },
      });
    } catch (error) {
      throw new GithubApiError(error?.message || "Network request failed");
    }

    if (response.status === 401) {
      throw new GithubAuthError();
    }

    if (allowNotFound && response.status === 404) {
      return null;
    }

    if (!response.ok) {
      throw new GithubApiError(`GitHub request failed (${response.status})`, response.status);
    }

    return response.status === 204 ? null : response.json();
  }

  async verifyRepository() {
    await this.request(this.baseUrl);
  }

  async getJsonFile(path) {
    const payload = await this.request(`${this.baseUrl}/contents/${encodePath(path)}`, {}, true);
    if (!payload) {
      return null;
    }

    try {
      return {
        sha: payload.sha,
        data: JSON.parse(decodeBase64Utf8(payload.content)),
      };
    } catch {
      throw new GithubApiError(`JSON could not be read: ${path}`);
    }
  }

  async listDirectory(path) {
    const payload = await this.request(`${this.baseUrl}/contents/${encodePath(path)}`, {}, true);
    return Array.isArray(payload) ? payload : [];
  }

  async putJsonFile(path, data, { sha = null, message }) {
    const body = {
      message,
      content: encodeBase64Utf8(`${JSON.stringify(data, null, 2)}\n`),
    };
    if (sha) {
      body.sha = sha;
    }

    const payload = await this.request(`${this.baseUrl}/contents/${encodePath(path)}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

    return { sha: payload.content.sha, data };
  }
}
