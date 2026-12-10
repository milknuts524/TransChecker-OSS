const recordingRoles = ['field'];

export function recordingDeadline(account) {
  return recordingRoles.includes(account?.role) ? account.offlineExpires ?? account.expires : account?.expires;
}

export function canRecordOffline(account, now) {
  return recordingRoles.includes(account?.role) && recordingDeadline(account) > now;
}
