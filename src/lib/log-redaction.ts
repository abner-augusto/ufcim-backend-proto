const QUERY_STRING = /\?\S*/g;
const INVITATION_TOKEN = /(\/invitations\/)[^/\s]+/g;

export function redactForLog(line: string): string {
  return line.replace(QUERY_STRING, '').replace(INVITATION_TOKEN, '$1[token]');
}
