import { ERROR_CODES } from '../../shared/constants.js';

const HTTP_CODE_MAP = new Map([
  [401, ERROR_CODES.AUTH_EXPIRED],
  [403, ERROR_CODES.HTTP_FORBIDDEN],
  [404, ERROR_CODES.HTTP_NOT_FOUND],
]);

export function codeForError(error) {
  if (!error) return ERROR_CODES.UNKNOWN_ERROR;
  if (error.code && Object.values(ERROR_CODES).includes(error.code)) return error.code;
  if (error.name === 'AbortError') return ERROR_CODES.CANCELED;
  if (typeof error.status === 'number') {
    return HTTP_CODE_MAP.get(error.status) || ERROR_CODES.NETWORK_ERROR;
  }
  if (['EACCES', 'EPERM', 'ENOSPC', 'EROFS', 'ENOENT', 'EEXIST'].includes(error.code)) {
    return ERROR_CODES.DISK_ERROR;
  }
  if (/ffmpeg/i.test(error.message || '')) return ERROR_CODES.FFMPEG_ERROR;
  if (/decrypt|aes/i.test(error.message || '')) return ERROR_CODES.DECRYPT_ERROR;
  if (/merge|concat/i.test(error.message || '')) return ERROR_CODES.MERGE_ERROR;
  if (/fetch|network|timeout|ECONN|ENOTFOUND|EAI_AGAIN/i.test(error.message || error.code || '')) {
    return ERROR_CODES.NETWORK_ERROR;
  }
  return ERROR_CODES.UNKNOWN_ERROR;
}

export function publicError(error) {
  return {
    code: codeForError(error),
    message: error?.message || String(error || 'Unknown error'),
  };
}
