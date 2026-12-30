/**
 * Turns error messages from the system, the SFTP server and ssh2 into readable, translated text.
 * The original message is kept in parentheses because it carries the details (path, host, port).
 * Anything unknown (including our own, already translated messages) is returned unchanged.
 */
import { type Messages, msg } from './i18n'

type Key = keyof Messages['systemErrors']

/** Node.js error codes, e.g. "connect ECONNREFUSED 10.0.0.1:22" or "ENOENT: no such file or directory, open '/x'". */
const CODES: Record<string, Key> = {
  ECONNREFUSED: 'refused',
  ECONNRESET: 'reset',
  EPIPE: 'reset',
  ETIMEDOUT: 'timeout',
  ENOTFOUND: 'unknownHost',
  EAI_AGAIN: 'unknownHost',
  EHOSTUNREACH: 'unreachable',
  ENETUNREACH: 'unreachable',
  EACCES: 'denied',
  EPERM: 'denied',
  ENOENT: 'notFound',
  EEXIST: 'exists',
  ENOTEMPTY: 'notEmpty',
  ENOSPC: 'noSpace',
  EDQUOT: 'noSpace',
  EISDIR: 'isFolder',
  ENOTDIR: 'notFolder',
  EBUSY: 'busy',
  EROFS: 'readOnly',
  ENAMETOOLONG: 'nameTooLong'
}

/** Complete messages of SFTP servers and ssh2. */
const TEXTS: Array<[RegExp, Key]> = [
  [/^permission denied$/i, 'denied'],
  [/^no such file$/i, 'notFound'],
  [/^failure$/i, 'failure'],
  [/^(operation unsupported|server does not support)/i, 'unsupported'],
  [/^(no connection|connection lost|not connected|no response from server)$/i, 'reset'],
  [/^all configured authentication methods failed$/i, 'authFailed'],
  [/^timed out while waiting for handshake$/i, 'timeout'],
  [/^keepalive timeout$/i, 'timeout']
]

export function localizeError(message: string): string {
  const code = /^(?:[a-z]+ )?(E[A-Z_]+)\b/.exec(message)?.[1]
  const key = (code && CODES[code]) || TEXTS.find(([re]) => re.test(message))?.[1]
  return key ? `${msg().systemErrors[key]} (${message})` : message
}
