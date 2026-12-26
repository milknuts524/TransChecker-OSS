import { m, joinMessages, localizedTime, setText, setTextAttribute, translatedOption, getMessage, getLanguage } from './i18n.js';
import { recordingDeadline, canRecordOffline } from './session-policy.js';
const byId = id => document.getElementById(id);
const originalTraining = {
  id: '00000000-0000-4000-8000-000000000000',
  name: '初回イベント'
};
const trainingCacheKey = 'transchecker-oss-trainings';
const activeTrainingKey = 'transchecker-oss-active-training';
let trainings = [originalTraining];
let activeTraining = originalTraining.id;
let trainingRequest = 0;
let tripRequest = 0;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const time = localizedTime;
const canvas = document.createElement('canvas');
const context = canvas.getContext('2d', {
  willReadFrequently: true
});
let database;
let device;
let deviceName;
const deviceNameKey = 'transchecker-oss-device-name';
let staff;
let expiryTimer;
let sessionRequest = 0;
const staffCacheKey = 'transchecker-oss-staff';
const recordingRoles = ['field'];
const passageRoles = ['field'];
const roleViews = {
  field: ['issue', 'passage'],
  hq: ['summary']
};
const roleLabels = {
  field: m("担当者"),
  hq: m("管理者")
};
const memberIdPattern = /^[a-zA-Z0-9_-]{1,40}$/;
const ownsEntry = (entry, owner) => (entry.module ?? 'field') === owner.role && (entry.staff === owner.id || owner.role === 'field' && entry.staff === undefined);
let syncing = false;
let cameraSession = 0;
let activeCamera;
let stream;
let lastCameraCode;
let lastCameraDetection = 0;
let scanNoticeTimer;
let savingPassage = false;
let summaryRequest = 0;
let lastSummaryAt;
function canUseTraining(account, training) {
  return Boolean(account && training) && (!account.trainings || account.trainings.includes(training));
}
function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('transchecker-oss-training', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('pending', {
      keyPath: 'id'
    });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
function transact(mode, operation) {
  return new Promise((resolve, reject) => {
    const transaction = database.transaction('pending', mode);
    const request = operation(transaction.objectStore('pending'));
    transaction.oncomplete = () => resolve(request?.result);
    transaction.onabort = () => reject(transaction.error);
  });
}
async function sync() {
  if (!database || syncing || !recordingRoles.includes(staff?.role)) return;
  const owner = staff;
  syncing = true;
  const status = byId('sync-status');
  try {
    const queue = await transact('readonly', store => store.getAll());
    const eligible = queue.filter(entry => {
      const training = entry.training ?? originalTraining.id;
      return ownsEntry(entry, owner) && canUseTraining(owner, training) && !isTrainingClosed(training);
    });
    const batches = new Map();
    for (const entry of eligible) {
      const endpoint = entry.kind === 'issue' || entry.kind === 'passage' ? '/api/events' : `/api/${owner.role}`;
      const training = entry.training ?? originalTraining.id;
      const key = JSON.stringify([endpoint, training]);
      if (!batches.has(key)) batches.set(key, {
        endpoint,
        training,
        entries: []
      });
      batches.get(key).entries.push(entry);
    }
    for (const {
      endpoint,
      training,
      entries
    } of batches.values()) {
      for (let offset = 0; offset < entries.length && staff === owner; offset += 100) {
        const pending = entries.slice(offset, offset + 100);
        setText(status, m("同期中"));
        const response = await fetch(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json'
          },
          body: JSON.stringify(pending),
          signal: AbortSignal.timeout(8000)
        });
        if (await applyClosedResponse(response, training)) break;
        if (!response.ok) throw new Error(String(response.status));
        const {
          accepted
        } = await response.json();
        if (!Array.isArray(accepted) || pending.some(event => !accepted.includes(event.id))) {
          throw new Error('Incomplete acknowledgement');
        }
        await transact('readwrite', store => {
          for (const event of pending) store.delete(event.id);
        });
      }
    }
    if (staff !== owner) return;
    if (passageRoles.includes(owner.role) && canUseTraining(owner, activeTraining) && !isTrainingClosed(activeTraining)) {
      const training = activeTraining;
      const response = await fetch('/api/device-contact', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          training,
          device,
          name: deviceName || null
        }),
        signal: AbortSignal.timeout(8000)
      });
      if (!response.ok && !(await applyClosedResponse(response, training))) throw new Error(String(response.status));
    }
    if (staff !== owner) return;
    const remaining = await transact('readonly', store => store.getAll());
    const own = remaining.filter(entry => ownsEntry(entry, owner) && canUseTraining(owner, entry.training ?? originalTraining.id));
    const closed = own.filter(entry => isTrainingClosed(entry.training ?? originalTraining.id)).length;
    const blocked = remaining.length - own.length;
    const counts = [own.length > closed && m("同期待ち {0}件", [own.length - closed]), closed && m("イベント終了のため送信停止 {0}件", [closed]), blocked && m("この権限では送信できない記録 {0}件", [blocked])].filter(Boolean);
    setText(status, counts.length ? m("端末に保存済み（{0}）", [joinMessages(counts, m("・"))]) : m("未送信の記録はありません"));
  } catch (error) {
    const count = await transact('readonly', store => store.count()).catch(() => null);
    if (staff !== owner) return;
    if (error.message === '401') {
      setStaff(undefined, m("同期権限を確認できません。未送信記録は端末に保持しています（{0}）", [count ?? m("件数不明")]));
      return;
    }
    if (error.message === '403') {
      setText(status, m("送信権限を再確認します。未送信記録は端末に保持しています（{0}）", [count ?? m("件数不明")]));
      void checkSession(false);
      return;
    }
    setText(status, count === null ? m("端末の保存状態を確認できません") : error.message === '409' ? m("同期に競合があります（未送信 {0}件）", [count]) : m("同期できません。端末に保存済み（未送信 {0}件）", [count]));
  } finally {
    syncing = false;
  }
}
async function record(kind, person, training, transport = {}) {
  const role = staff?.role;
  if (!(role === 'field' || passageRoles.includes(role) && kind === 'passage' && transport.checkpoint) || !canUseTraining(staff, training) || isTrainingClosed(training) || Date.now() >= recordingDeadline(staff)) throw new Error('Staff session expired');
  const event = {
    id: crypto.randomUUID(),
    person,
    kind,
    device,
    training,
    staff: staff.id,
    module: role,
    device_name: deviceName || null,
    recorded: Date.now(),
    ...transport
  };
  await enqueue(event);
}
async function enqueue(entry) {
  await transact('readwrite', store => store.add(entry));
  setText(byId('sync-status'), m("端末に保存済み・同期確認待ち"));
  void sync();
}
function fillTag(tag, person, training) {
  const qr = window.qrcode(0, 'M');
  qr.addData(`transchecker:v2:${training}:${person}`);
  qr.make();
  const image = new Image();
  setTextAttribute(image, "alt", m("受付タグのQRコード"));
  image.src = qr.createDataURL(6, 24);
  const code = document.createElement('p');
  setText(code, person);
  const trainingName = document.createElement('p');
  setText(trainingName, trainings.find(item => item.id === training)?.name ?? '');
  const link = document.createElement('a');
  const url = new URL('/tag', location.origin);
  url.hash = training + ':' + person;
  link.href = url.href;
  link.target = '_blank';
  link.rel = 'noopener';
  setText(link, m("本人用QR表示・印刷リンクを開く"));
  const address = document.createElement('input');
  address.readOnly = true;
  address.value = url.href;
  setTextAttribute(address, 'aria-label', m("本人用QRリンク"));
  tag.replaceChildren(image, code, trainingName, link, address);
}
function setTagVisible(visible) {
  for (const id of ['tag', 'print', 'next-issue']) byId(id).hidden = !visible;
  byId('restore-tag').hidden = visible;
}
byId('issue-button').onclick = async event => {
  const button = event.currentTarget;
  const result = byId('issue-result');
  button.disabled = true;
  try {
    const training = activeTraining;
    const owner = staff?.id;
    const person = crypto.randomUUID();
    await record('issue', person, training);
    if (training !== activeTraining || staff?.id !== owner) return;
    fillTag(byId('tag'), person, training);
    setTagVisible(true);
    setText(result, m("受付を端末に保存しました"));
  } catch {
    setText(result, m("受付を完了できませんでした"));
  } finally {
    button.disabled = staff?.role !== 'field' || isTrainingClosed(activeTraining);
  }
};
byId('print').onclick = () => window.print();
byId('next-issue').onclick = () => {
  setTagVisible(false);
  setText(byId('issue-result'), '');
  byId('issue-button').focus();
};
byId('restore-tag').onclick = () => {
  setTagVisible(true);
  byId('print').focus();
};
function parseTag(raw) {
  const value = raw.trim();
  if (/^https?:\/\//i.test(value)) {
    try {
      const url = new URL(value);
      if (url.pathname !== '/tag' || url.search) return;
      const [training, person, extra] = url.hash.slice(1).split(':');
      if (extra === undefined && uuid.test(training) && uuid.test(person)) return {
        training,
        person
      };
    } catch {
      return;
    }
    return;
  }
  const parts = raw.trim().split(':');
  const person = parts.at(-1);
  if (!uuid.test(person)) return;
  if (parts.length === 1) return {
    person,
    training: activeTraining
  };
  if (parts[0] !== 'transchecker') return;
  if (parts.length === 3 && parts[1] === 'v1') return {
    person,
    training: originalTraining.id
  };
  if (parts.length === 4 && parts[1] === 'v2' && uuid.test(parts[2])) return {
    person,
    training: parts[2]
  };
}
async function passage(raw) {
  const result = byId('scan-result');
  const tag = parseTag(raw);
  if (!tag) {
    byId('code').setAttribute('aria-invalid', 'true');
    setText(result, m("TransCheckerのQRまたはタグIDを入力してください"));
    return false;
  }
  const {
    person,
    training
  } = tag;
  if (training !== activeTraining) {
    setText(result, m("別のイベントのQRです。イベントを確認してください"));
    return false;
  }
  if (savingPassage) return false;
  const selected = byId('checkpoint').selectedOptions[0];
  if (!selected || selected.disabled) {
    setText(result, m("記録する地点を選び直してください"));
    return false;
  }
  savingPassage = true;
  try {
    const [id, stage] = selected.value.split(':');
    const location = stage === 'checkpoint' ? {
      checkpoint: id
    } : id ? {
      trip: id,
      stage
    } : {};
    await record('passage', person, training, location);
    const action = stage === 'boarding' ? m("乗車") : stage === 'arrival' ? m("到着") : m("通過");
    if (training === activeTraining) {
      setText(result, m("{0}を端末に保存しました（{1}）", [action, person.slice(0, 8)]));
    }
    return true;
  } catch {
    setText(result, m("通過を保存できませんでした。もう一度読み取ってください"));
    return false;
  } finally {
    savingPassage = false;
  }
}
byId('code').addEventListener('input', () => byId('code').removeAttribute('aria-invalid'));
byId('scan-form').onsubmit = async event => {
  event.preventDefault();
  const input = byId('code');
  if (database && (await passage(input.value))) {
    input.value = '';
    input.focus();
  }
};
function stopCamera() {
  cameraSession++;
  clearTimeout(scanNoticeTimer);
  setText(byId('scan-notice'), '');
  lastCameraCode = undefined;
  stream?.getTracks().forEach(track => track.stop());
  stream = undefined;
  if (activeCamera) {
    activeCamera.video.srcObject = null;
    activeCamera.video.hidden = true;
    setText(activeCamera.button, m("カメラを開く"));
    activeCamera = undefined;
  }
}
function showScanNotice(message) {
  const notice = byId('scan-notice');
  setText(notice, m("✓ {0}", [message]));
  clearTimeout(scanNoticeTimer);
  scanNoticeTimer = setTimeout(() => {
    setText(notice, '');
  }, 2000);
}
async function scanFrame(session, camera) {
  if (session !== cameraSession) return;
  const {
    video,
    status,
    read,
    single
  } = camera;
  if (video.readyState >= 2 && video.videoWidth) {
    canvas.width = Math.min(video.videoWidth, 640);
    canvas.height = Math.round(video.videoHeight * canvas.width / video.videoWidth);
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
    const qr = window.jsQR(pixels.data, canvas.width, canvas.height, {
      inversionAttempts: 'dontInvert'
    });
    if (qr) {
      const now = performance.now();
      const alreadyRecorded = qr.data === lastCameraCode && now - lastCameraDetection < 750;
      lastCameraDetection = now;
      if (!alreadyRecorded && (await read(qr.data)) && session === cameraSession) {
        const message = getMessage(status);
        if (single) stopCamera();else lastCameraCode = qr.data;
        showScanNotice(message);
      }
    }
  }
  if (session === cameraSession) setTimeout(() => void scanFrame(session, camera), 120);
}
function bindCamera(buttonId, videoId, statusId, view, read, single = false) {
  const camera = {
    button: byId(buttonId),
    video: byId(videoId),
    status: byId(statusId),
    view,
    read,
    single
  };
  camera.button.onclick = async () => {
    const wasOpen = activeCamera === camera;
    stopCamera();
    if (wasOpen) return;
    const session = cameraSession;
    activeCamera = camera;
    setText(camera.status, '');
    setText(camera.button, m("カメラを閉じる"));
    try {
      const opened = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: {
            ideal: 'environment'
          }
        }
      });
      if (session !== cameraSession) {
        opened.getTracks().forEach(track => track.stop());
        return;
      }
      stream = opened;
      camera.video.srcObject = stream;
      camera.video.hidden = false;
      await camera.video.play();
      void scanFrame(session, camera);
    } catch {
      if (session !== cameraSession) return;
      stopCamera();
      setText(camera.status, m("カメラを開けません。カメラの許可を確認するか、タグIDを入力してください"));
    }
  };
}
bindCamera('camera', 'preview', 'scan-result', 'passage', passage);
async function staffFetch(path, options) {
  const owner = staff;
  const training = activeTraining;
  const response = await fetch(path, options);
  if (owner && staff === owner) {
    if (options?.method === 'POST') await applyClosedResponse(response, training);
    if (response.status === 401) setStaff(undefined, m("権限を確認できません。未送信記録は端末に保持しています"));
    if (response.status === 403) void checkSession(false);
  }
  return response;
}
async function refresh() {
  const request = ++summaryRequest;
  const status = byId('summary-status');
  setText(status, m("同期結果を取得中"));
  try {
    const response = await staffFetch(`/api/summary?training=${activeTraining}`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(8000)
    });
    if (!response.ok) throw new Error();
    const {
      asOf,
      rows,
      trips,
      checkpoints,
      devices,
      destinations
    } = await response.json();
    if (request !== summaryRequest) return;
    renderTripCounts(trips);
    renderDestinations(destinations);
    renderDeviceStatus(devices, asOf);
    const list = byId('checkpoint-list');
    list.replaceChildren(...checkpoints.map(({
      name
    }) => {
      const item = document.createElement('li');
      setText(item, name);
      return item;
    }));
    setText(byId('totals'), m("発行済みID {0}件 ／ 発行記録待ち {1}件", [rows.filter(row => row.issued).length, rows.filter(row => !row.issued).length]));
    byId('rows').replaceChildren(...rows.map(row => {
      const tr = document.createElement('tr');
      const location = row.clockConflict ? m("要確認") : row.location ? row.tripName ? m("{0}（{1}・{2}）", [row.location, row.tripName, row.stage === 'boarding' ? m("乗車") : m("到着")]) : row.location : row.kind === 'issue' ? m("受付") : m("通過地点");
      const tag = document.createElement('button');
      tag.type = 'button';
      tag.className = 'tag-link';
      setText(tag, row.person);
      tag.onclick = () => openHistory(row.person);
      tr.dataset.person = row.person;
      tr.insertCell().append(tag);
      for (const value of [location, time(row.recorded), time(row.received), row.clockConflict ? m("端末時刻の前後関係を確認") : row.issued ? m("発行済み") : m("発行記録待ち")]) {
        const cell = tr.insertCell();
        setText(cell, value);
      }
      return tr;
    }));
    filterTags();
    lastSummaryAt = asOf;
    setText(status, m("中央取得時刻 {0}。現場端末の未送信記録は反映されません", [time(asOf)]));
  } catch {
    if (request !== summaryRequest) return;
    setText(status, lastSummaryAt ? m("中央に接続できません。前回の取得時刻 {0}", [time(lastSummaryAt)]) : m("中央に接続できません。取得済みの記録はありません"));
  }
}
let attendanceRequest = 0;
let attendanceRows = [];
let attendanceTraining;
let attendanceSettingsRevision = 0;
let printWindow;
function clearAttendance() {
  attendanceRequest++;
  attendanceRows = [];
  attendanceTraining = undefined;
  byId('attendance-rows').replaceChildren();
  setText(byId('attendance-status'), '');
  byId('attendance-labels').value = '';
  byId('attendance-history').replaceChildren();
  byId('attendance-show-removed').checked = false;
  byId('attendance-checkpoint-form').reset();
  byId('attendance-checkpoint').replaceChildren(translatedOption(m("イベントのすべての通過"), ''));
  byId('print-roster').disabled = true;
}
async function refreshAttendance() {
  if (staff?.role !== 'hq') return;
  const request = ++attendanceRequest;
  const training = activeTraining;
  byId('attendance-rows').replaceChildren();
  byId('print-roster').disabled = true;
  try {
    const response = await staffFetch(`/api/attendance?training=${training}`, {
      signal: AbortSignal.timeout(8000)
    });
    if (!response.ok) throw new Error();
    const {
      rows,
      settings,
      checkpoints,
      history
    } = await response.json();
    if (request !== attendanceRequest) return;
    attendanceRows = rows.filter(row => !row.removed);
    attendanceTraining = training;
    attendanceSettingsRevision = settings.revision;
    const checkpointSelect = byId('attendance-checkpoint');
    checkpointSelect.replaceChildren(translatedOption(m("イベントのすべての通過"), ''), ...checkpoints.map(item => translatedOption(item.name, item.id)));
    checkpointSelect.value = settings.checkpoint ?? '';
    const actionLabels = {
      rename: m("登録名修正"),
      remove: m("登録解除"),
      restore: m("登録復帰"),
      checkpoint: m("出席確認地点変更")
    };
    byId('attendance-history').replaceChildren(...history.map(entry => {
      const item = document.createElement('li');
      setText(item, m("{0} ／ {1} ／ {2}{3}", [time(entry.at), actionLabels[entry.action], entry.staff, entry.person ? ' ／ ' + entry.person : '']));
      return item;
    }));
    for (const entry of rows.filter(row => !row.removed || byId('attendance-show-removed').checked)) {
      const row = byId('attendance-rows').insertRow();
      row.dataset.person = entry.person;
      setText(row.insertCell(), entry.label);
      setText(row.insertCell(), entry.removed ? m("登録解除済み") : entry.checked === null ? m("未確認") : m("出席確認 {0}", [time(entry.checked)]));
      const link = document.createElement('a');
      const url = new URL('/tag', location.origin);
      url.hash = training + ':' + entry.person;
      link.href = url.href;
      link.target = '_blank';
      link.rel = 'noopener';
      setText(link, m("QR表示・印刷"));
      const qrCell = row.insertCell();
      if (!entry.removed) qrCell.append(link);
      const controls = row.insertCell();
      if (!entry.removed) {
        const edit = document.createElement('button');
        edit.type = 'button';
        setText(edit, m("登録名を修正"));
        edit.dataset.rosterAction = 'rename';
        edit.onclick = () => {
          const form = document.createElement('form');
          const label = document.createElement('label');
          setText(label, m("新しい登録名"));
          const input = document.createElement('input');
          input.required = true; input.maxLength = 80; input.value = entry.label;
          label.append(input);
          const save = document.createElement('button'); save.type = 'submit';
          setText(save, m("修正を保存"));
          const cancel = document.createElement('button'); cancel.type = 'button';
          setText(cancel, m("キャンセル"));
          const status = document.createElement('p'); status.id = `rename-status-${entry.person}`; status.setAttribute('role', 'status');
          input.setAttribute('aria-describedby', status.id);
          input.oninput = () => input.removeAttribute('aria-invalid');
          const previous = [...controls.childNodes];
          cancel.onclick = () => { controls.replaceChildren(...previous); edit.focus(); };
          form.onsubmit = async event => {
            event.preventDefault();
            if (!input.value.trim()) {
              setText(status, m("登録名を入力してください")); input.setAttribute('aria-invalid', 'true'); input.focus(); return;
            }
            const updated = await updateAttendance(save, { action: 'rename', person: entry.person, label: input.value.trim(), expected: entry.revision }, status);
            if (!updated && input.isConnected) input.focus();
          };
          form.onkeydown = event => { if (event.key === 'Escape') { event.preventDefault(); cancel.click(); } };
          form.append(label, save, cancel, status); controls.replaceChildren(form); input.focus(); input.select();
        };
        controls.append(edit);
      }
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.dataset.rosterAction = 'remove';
      setText(remove, entry.removed ? m("名簿に復帰") : m("登録解除"));
      remove.onclick = () => {
        if (entry.removed) {
          void updateAttendance(remove, { action: 'restore', person: entry.person, expected: entry.revision }); return;
        }
        const question = document.createElement('p'); question.id = `remove-question-${entry.person}`;
        setText(question, m("{0} の名簿登録を解除しますか？ 記録履歴は保持されます。", [entry.label]));
        const confirm = document.createElement('button'); confirm.type = 'button';
        setText(confirm, m("登録解除を確定")); confirm.setAttribute('aria-describedby', question.id);
        const cancel = document.createElement('button'); cancel.type = 'button'; setText(cancel, m("キャンセル"));
        const status = document.createElement('p'); status.setAttribute('role', 'status');
        const previous = [...controls.childNodes];
        cancel.onclick = () => { controls.replaceChildren(...previous); remove.focus(); };
        confirm.onclick = () => void updateAttendance(confirm, { action: 'remove', person: entry.person, expected: entry.revision }, status);
        controls.replaceChildren(question, confirm, cancel, status); confirm.focus();
      };
      controls.append(remove);
    }
    setText(byId('attendance-status'), m("登録 {0}人 ／ 出席確認 {1}人。{2}の有効な通過記録で判定します", [attendanceRows.length, attendanceRows.filter(row => row.checked !== null).length, settings.checkpoint ? m("指定した地点") : m("イベントのすべての地点")]));
    byId('print-roster').disabled = !attendanceRows.length;
  } catch {
    if (request === attendanceRequest) setText(byId('attendance-status'), m("名簿を取得できません"));
  }
}
async function updateAttendance(button, fields, status = byId('attendance-status')) {
  const training = activeTraining;
  const owner = staff;
  button.disabled = true;
  try {
    const response = await staffFetch('/api/attendance', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        training,
        ...fields
      }),
      signal: AbortSignal.timeout(8000)
    });
    if (training !== activeTraining || owner !== staff) return false;
    if (!response.ok) {
      setText(status, response.status === 409 ? m("他の更新または同じ登録名があります。出席状況を更新して確認してください") : m("更新できません。入力とイベントの状態を確認してください"));
      return false;
    }
    const restoreFocus = button.closest('#attendance-rows')?.contains(document.activeElement) || button.disabled && document.activeElement === document.body;
    await refreshAttendance();
    if (fields.person && restoreFocus) {
      const row = [...byId('attendance-rows').rows].find(row => row.dataset.person === fields.person);
      (row?.querySelector(`[data-roster-action="${fields.action === 'rename' ? 'rename' : 'remove'}"]`) ?? byId('refresh-attendance')).focus();
    }
    return true;
  } catch {
    if (training === activeTraining && owner === staff) setText(status, m("更新結果を確認できません"));
    return false;
  } finally {
    button.disabled = false;
  }
}
byId('attendance-checkpoint-form').onsubmit = event => {
  event.preventDefault();
  void updateAttendance(event.submitter, {
    action: 'checkpoint',
    checkpoint: byId('attendance-checkpoint').value || null,
    expected: attendanceSettingsRevision
  });
};
byId('attendance-show-removed').onchange = refreshAttendance;
byId('refresh-attendance').onclick = refreshAttendance;
byId('attendance-overview').ontoggle = () => {
  if (byId('attendance-overview').open && staff?.role === 'hq') void refreshAttendance();
};
byId('attendance-form').onsubmit = async event => {
  event.preventDefault();
  const training = activeTraining;
  const button = event.submitter;
  const labels = byId('attendance-labels').value.split(/\r?\n/).map(value => value.trim()).filter(Boolean);
  button.disabled = true;
  try {
    const response = await staffFetch('/api/attendance', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        training,
        device,
        labels
      }),
      signal: AbortSignal.timeout(8000)
    });
    if (training !== activeTraining || staff?.role !== 'hq') return;
    if (!response.ok) {
      setText(byId('attendance-status'), response.status === 409 ? m("同じ登録名があります。番号等を付けて区別してください") : m("登録できません。1回100人以内、1行80文字以内で入力してください"));
      return;
    }
    byId('attendance-labels').value = '';
    await refreshAttendance();
    void refresh();
  } catch {
    setText(byId('attendance-status'), m("登録結果を確認できません。名簿を更新してください"));
  } finally {
    button.disabled = false;
  }
};
byId('print-roster').onclick = () => {
  if (staff?.role !== 'hq' || attendanceTraining !== activeTraining || !attendanceRows.length) return;
  const entries = attendanceRows.map(({
    person,
    label
  }) => ({
    person,
    label
  }));
  const training = activeTraining;
  printWindow = window.open('/tag', '_blank');
  if (!printWindow) {
    setText(byId('attendance-status'), m("印刷画面のポップアップを許可してください"));
    return;
  }
  const ready = event => {
    if (event.origin !== location.origin || event.source !== printWindow || event.data?.type !== 'transchecker-print-ready') return;
    window.removeEventListener('message', ready);
    if (staff?.role === 'hq' && activeTraining === training) {
      printWindow.postMessage({
        type: 'transchecker-print',
        training,
        entries
      }, location.origin);
    }
  };
  window.addEventListener('message', ready);
  setTimeout(() => window.removeEventListener('message', ready), 15000);
};
function filterTags() {
  const query = byId('tag-search').value.trim().toLowerCase();
  let matches = 0;
  for (const row of byId('rows').rows) {
    row.hidden = !row.dataset.person.includes(query);
    if (!row.hidden) matches++;
  }
  byId('lookup-tag').disabled = !uuid.test(query);
  setText(byId('search-status'), query ? m("一致するタグ {0}件", [matches]) : '');
}
const historyDialog = byId('history-dialog');
let historyRequest = 0;
let historyOpener;
historyDialog.addEventListener('close', () => {
  const target = historyOpener?.isConnected && historyOpener.getClientRects().length ? historyOpener : byId('tag-search');
  if (target.getClientRects().length) target.focus();
});
async function openHistory(person, showReplacement = false) {
  const request = ++historyRequest;
  const training = activeTraining;
  const rebuildingFocusedDialog = historyDialog.open && (historyDialog.contains(document.activeElement) || document.activeElement === document.body);
  if (!historyDialog.open) historyOpener = document.activeElement;
  const status = byId('history-status');
  const list = byId('history-events');
  setText(byId('history-tag'), person);
  setText(status, m("履歴を取得中"));
  list.replaceChildren();
  for (const id of ['tag-actions', 'tag-changes', 'replacement-tag', 'transfer-actions', 'transfer-history']) byId(id).replaceChildren();
  byId('replacement-tag').hidden = true;
  byId('print-replacement').hidden = true;
  if (!historyDialog.open) historyDialog.showModal();
  else if (rebuildingFocusedDialog) historyDialog.querySelector('form[method=dialog] button').focus();
  try {
    const response = await staffFetch(`/api/history?training=${training}&person=${person}`, {
      signal: AbortSignal.timeout(8000)
    });
    if (!response.ok) throw new Error();
    const {
      events,
      links,
      current,
      transfers,
      transferSources,
      trips
    } = await response.json();
    if (request !== historyRequest || !historyDialog.open) return;
    setText(byId('history-tag'), current === person ? person : m("{0} ／ 現在のタグ {1}", [person, current]));
    renderTagActions({
      person,
      current,
      training,
      events,
      links,
      showReplacement
    });
    renderTransfers(current, training, transfers, transferSources, trips);
    for (const entry of events) {
      const item = document.createElement('li');
      const label = document.createElement('strong');
      const action = entry.stage === 'boarding' ? m("乗車") : entry.stage === 'arrival' ? m("到着") : entry.kind === 'issue' ? m("受付") : m("通過");
      setText(label, m("{0}{1}", [action, entry.cancelled ? m("（取消済み）") : '']));
      if (entry.location) setText(label, m("{0}{1}", [getMessage(label), m(" ／ {0}", [entry.location])]));
      if (entry.tripName) setText(label, m("{0}{1}", [getMessage(label), m("（{0}）", [entry.tripName])]));
      const dates = document.createElement('p');
      setText(dates, m("端末記録 {0} ／ 中央受信 {1} ／ 記録担当者 {2} ／ 端末 {3} ／ 記録時のタグ {4}", [time(entry.recorded), time(entry.received), entry.staff ?? m("未記録"), entry.deviceName ?? m("名称未設定"), entry.person]));
      item.append(label, dates);
      if (entry.cancelled) {
        const reason = document.createElement('p');
        setText(reason, m("取消 {0} ／ 取消担当者 {1} ／ 理由 {2}", [time(entry.cancelled), entry.cancelledBy ?? m("未記録"), entry.reason]));
        item.append(reason);
      } else if (entry.kind === 'passage') {
        item.append(cancellationForm(entry.id, person, training));
      }
      list.append(item);
    }
    setText(status, events.length ? '' : m("このイベントに該当する履歴はありません"));
  } catch {
    if (request === historyRequest) setText(status, m("中央から履歴を取得できません"));
  }
}
function renderTagActions({
  person,
  current,
  training,
  events,
  links,
  showReplacement
}) {
  const actions = byId('tag-actions');
  const changes = byId('tag-changes');
  const replacement = byId('replacement-tag');
  const print = byId('print-replacement');
  const show = () => {
    fillTag(replacement, current, training);
    replacement.hidden = false;
    print.hidden = false;
  };
  if (events.some(entry => entry.kind === 'issue')) {
    actions.append(tagActionForm('reissue', m("紛失タグを再発行"), {
      person: current
    }, person, training), tagActionForm('merge', m("別のタグをこの人に統合"), {
      person: current
    }, person, training));
    if (links.some(link => link.kind === 'reissue' && link.source === current)) {
      const button = document.createElement('button');
      button.type = 'button';
      setText(button, m("再発行したQRを表示"));
      button.onclick = show;
      actions.append(button);
      if (showReplacement) show();
    }
  }
  for (const entry of links) {
    const item = document.createElement('li');
    const label = document.createElement('p');
    setText(label, m("{0} ／ {1} → {2} ／ {3} ／ {4} ／ 理由 {5}", [entry.kind === 'merge' ? m("統合") : m("再発行"), entry.source, entry.target, time(entry.at), entry.staff, entry.reason]));
    item.append(label);
    if (entry.undone) {
      const undone = document.createElement('p');
      setText(undone, m("統合取消 ／ {0} ／ {1} ／ 理由 {2}", [time(entry.undone), entry.undoStaff, entry.undoReason]));
      item.append(undone);
    } else if (entry.kind === 'merge') {
      item.append(tagActionForm('undo', m("この統合を取り消す"), {
        link: entry.id
      }, person, training));
    }
    changes.append(item);
  }
}
function tagActionForm(action, title, fields, person, training) {
  const details = document.createElement('details');
  details.dataset.tagAction = action;
  const summary = document.createElement('summary');
  setText(summary, title);
  const form = document.createElement('form');
  const input = (label, length) => {
    const wrapper = document.createElement('label');
    setText(wrapper, label + ' ');
    const control = document.createElement('input');
    control.required = true;
    control.maxLength = length;
    control.autocomplete = 'off';
    wrapper.append(control);
    form.append(wrapper);
    return control;
  };
  const other = action === 'merge' ? input(m("統合する別のタグID"), 36) : undefined;
  const reason = input(m("理由"), 200);
  const submit = document.createElement('button');
  submit.type = 'submit';
  setText(submit, m("{0}{1}", [title, m("（確定）")]));
  const status = document.createElement('p');
  status.setAttribute('role', 'status');
  status.id = `tag-action-status-${crypto.randomUUID()}`;
  for (const control of [reason, other].filter(Boolean)) {
    control.setAttribute('aria-describedby', status.id);
    control.oninput = () => control.removeAttribute('aria-invalid');
  }
  form.append(submit, status);
  details.append(summary, form);
  form.onsubmit = async event => {
    event.preventDefault();
    const note = reason.value.trim();
    const otherId = other?.value.trim().toLowerCase();
    if (!note || other && !uuid.test(otherId)) {
      setText(status, m("理由と、必要な場合は完全なタグIDを入力してください"));
      const invalid = !note ? reason : other; invalid.setAttribute('aria-invalid', 'true'); invalid.focus();
      return;
    }
    const request = historyRequest;
    submit.disabled = true;
    try {
      const response = await staffFetch('/api/tags', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          action,
          training,
          ...fields,
          other: otherId,
          reason: note
        }),
        signal: AbortSignal.timeout(8000)
      });
      if (!response.ok) {
        setText(status, response.status === 409 ? m("すでに処理されています。履歴を開き直してください") : response.status === 404 ? m("このイベントで対象の発行記録を確認できません") : m("操作を完了できませんでした"));
        return;
      }
      const result = await response.json();
      if (training === activeTraining && staff?.role === 'hq') void refresh();
      if (historyDialog.open && request === historyRequest) {
        void openHistory(result.person ?? person, action === 'reissue');
      }
    } catch {
      setText(status, m("処理結果を確認できません。履歴を開き直してください"));
    } finally {
      submit.disabled = false;
    }
  };
  return details;
}
byId('print-replacement').onclick = () => window.print();
function renderTransfers(person, training, transfers, sources, trips) {
  for (const change of transfers) {
    const entry = document.createElement('li');
    setText(entry, m("便・到着先変更 ／ {0}（{1}） → {2}（{3}） ／ {4} ／ {5} ／ 理由 {6}", [change.fromName, change.fromDestination, change.toName, change.toDestination, time(change.changed), change.staff, change.reason]));
    byId('transfer-history').append(entry);
  }
  if (!sources.length || trips.length < 2) return;
  const details = document.createElement('details');
  const title = document.createElement('summary');
  setText(title, m("便・到着先を変更"));
  const form = document.createElement('form');
  const makeControl = (name, control) => {
    const label = document.createElement('label');
    setText(label, name + ' ');
    label.append(control);
    form.append(label);
    return control;
  };
  const from = makeControl(m("変更元の便"), document.createElement('select'));
  const to = makeControl(m("変更先の便"), document.createElement('select'));
  const reason = makeControl(m("変更理由"), document.createElement('input'));
  reason.required = true;
  reason.maxLength = 200;
  for (const trip of trips.filter(trip => sources.includes(trip.id))) {
    from.add(translatedOption(m("{0}（{1}）", [trip.name, trip.destination]), trip.id));
  }
  const chooseDestination = () => {
    to.replaceChildren(translatedOption(m("変更先を選択"), ''));
    for (const trip of trips.filter(trip => trip.id !== from.value)) {
      to.add(translatedOption(m("{0}（{1}）", [trip.name, trip.destination]), trip.id));
    }
  };
  to.required = true;
  from.onchange = chooseDestination;
  chooseDestination();
  const button = document.createElement('button');
  setText(button, m("便・到着先の変更を確定"));
  const status = document.createElement('p');
  status.setAttribute('role', 'status');
  form.append(button, status);
  details.append(title, form);
  byId('transfer-actions').append(details);
  let draft;
  form.onsubmit = async event => {
    event.preventDefault();
    const note = reason.value.trim();
    if (!note) {
      setText(status, m("変更理由を入力してください"));
      return;
    }
    const key = JSON.stringify([from.value, to.value, note]);
    if (draft?.key !== key) draft = {
      key,
      id: crypto.randomUUID()
    };
    const request = historyRequest;
    button.disabled = true;
    try {
      const response = await staffFetch('/api/trip-transfers', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          id: draft.id,
          person,
          training,
          from: from.value,
          to: to.value,
          reason: note
        }),
        signal: AbortSignal.timeout(8000)
      });
      if (!response.ok) {
        setText(status, response.status === 409 ? m("乗車・到着または変更の状況が変わりました。履歴を開き直してください") : m("便の変更を完了できませんでした"));
        return;
      }
      if (training === activeTraining && staff?.role === 'hq') void refresh();
      if (historyDialog.open && request === historyRequest) void openHistory(person);
    } catch {
      setText(status, m("変更結果を確認できません。履歴を開き直してください"));
    } finally {
      button.disabled = false;
    }
  };
}
function cancellationForm(id, person, training) {
  const details = document.createElement('details');
  const title = document.createElement('summary');
  setText(title, m("この通過を取り消す"));
  const form = document.createElement('form');
  const label = document.createElement('label');
  const input = document.createElement('input');
  input.id = `reason-${id}`;
  input.maxLength = 200;
  input.required = true;
  label.htmlFor = input.id;
  setText(label, m("取消理由"));
  const button = document.createElement('button');
  setText(button, m("取消を確定"));
  const status = document.createElement('p');
  status.setAttribute('role', 'status');
  status.id = `cancel-status-${id}`;
  input.setAttribute('aria-describedby', status.id);
  input.oninput = () => input.removeAttribute('aria-invalid');
  form.append(label, input, button, status);
  details.append(title, form);
  form.onsubmit = async event => {
    event.preventDefault();
    const reason = input.value.trim();
    if (!reason) {
      setText(status, m("取消理由を入力してください")); input.setAttribute('aria-invalid', 'true'); input.focus();
      return;
    }
    button.disabled = true;
    const request = historyRequest;
    try {
      const response = await staffFetch('/api/passage-cancellations', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          id,
          training,
          device,
          reason
        }),
        signal: AbortSignal.timeout(8000)
      });
      if (!response.ok && response.status !== 409) throw new Error();
      if (training === activeTraining) void refresh();
      if (historyDialog.open && request === historyRequest) void openHistory(person);
    } catch {
      setText(status, m("取消結果を確認できません。接続を確認して再試行してください"));
    } finally {
      button.disabled = false;
    }
  };
  return details;
}
byId('tag-search').oninput = filterTags;
byId('lookup-tag').onclick = () => void openHistory(byId('tag-search').value.trim().toLowerCase());
function renderDeviceStatus(devices, asOf) {
  const body = byId('device-rows');
  body.replaceChildren();
  for (const entry of devices) {
    const row = body.insertRow();
    const id = entry.device.slice(0, 8);
    for (const value of [entry.name ? m("{0}（{1}）", [entry.name, id]) : m("名称未設定（{0}）", [id]), time(entry.contacted), entry.recorded === null ? m("未記録") : time(entry.recorded)]) setText(row.insertCell(), value);
  }
  setText(byId('device-overview-status'), asOf ? devices.length ? m("中央取得時刻 {0}", [time(asOf)]) : m("通信を確認した端末はありません") : '');
}
const auditLabels = {
  'csv-export': m("CSV出力"),
  'attendance-view': m("出席名簿を閲覧"),
  'training-close': m("イベントを終了"),
  'training-reopen': m("イベントを再開")
};
let auditRequest = 0;
function resetAudit() {
  auditRequest++;
  byId('audit-rows').replaceChildren();
  setText(byId('audit-status'), '');
}
function canViewAudit(role) {
  return ['hq'].includes(role);
}
async function refreshAudit() {
  if (!canViewAudit(staff?.role)) return;
  const request = ++auditRequest;
  const body = byId('audit-rows');
  const status = byId('audit-status');
  setText(status, m("監査記録を取得中"));
  try {
    const response = await staffFetch(`/api/audit?training=${activeTraining}`, {
      signal: AbortSignal.timeout(8000)
    });
    if (!response.ok) throw new Error();
    const {
      entries
    } = await response.json();
    if (request !== auditRequest) return;
    body.replaceChildren();
    for (const {
      at,
      staff,
      action,
      tag
    } of entries) {
      const row = body.insertRow();
      for (const value of [time(at), staff, auditLabels[action] ?? action, tag ?? '—']) {
        setText(row.insertCell(), value);
      }
    }
    setText(status, entries.length ? '' : m("監査記録はありません"));
  } catch {
    if (request === auditRequest) {
      body.replaceChildren();
      setText(status, m("監査記録を取得できません"));
    }
  }
}
byId('refresh-audit').onclick = refreshAudit;
byId('audit-overview').ontoggle = () => {
  if (byId('audit-overview').open && canViewAudit(staff?.role)) void refreshAudit();
};
function renderDestinations(destinations) {
  const body = byId('destination-rows');
  body.replaceChildren();
  for (const entry of destinations) {
    const row = body.insertRow();
    setText(row.insertCell(), entry.name);
    setText(row.insertCell(), entry.arrived);
  }
}
function renderTripCounts(trips) {
  const body = byId('trip-rows');
  body.replaceChildren();
  for (const trip of trips) {
    const row = body.insertRow();
    for (const value of [trip.name, trip.boarding, trip.destination, trip.boarded, trip.arrived, trip.awaiting, trip.diverted, trip.incoming]) {
      setText(row.insertCell(), value);
    }
  }
  byId('trip-table').hidden = !trips.length;
}
function checkpointKey() {
  return `transchecker-oss-checkpoint:${activeTraining}${staff?.role === 'field' ? '' : ':team'}`;
}
function applyLocations(checkpoints, trips) {
  const select = byId('checkpoint');
  const saved = localStorage.getItem(checkpointKey()) ?? '';
  const placeholder = translatedOption(staff?.role === 'field' ? m("通過地点") : m("通過地点を選択"), '');
  placeholder.disabled = staff?.role !== 'field';
  select.replaceChildren(placeholder);
  for (const checkpoint of checkpoints) {
    select.add(translatedOption(checkpoint.name, `${checkpoint.id}:checkpoint`));
  }
  for (const trip of trips) {
    select.add(translatedOption(m("{0}｜乗車：{1}", [trip.name, trip.boarding]), `${trip.id}:boarding`));
    select.add(translatedOption(m("{0}｜到着：{1}", [trip.name, trip.destination]), `${trip.id}:arrival`));
  }
  select.value = saved;
  if (select.selectedIndex < 0) {
    select.add(translatedOption(m("選択した地点を確認できません"), saved));
    select.value = saved;
    select.selectedOptions[0].disabled = true;
  }
}
async function loadLocations() {
  const training = activeTraining;
  const role = staff?.role;
  const request = ++tripRequest;
  const tripKey = `transchecker-oss-trips:${training}`;
  const locationKey = `transchecker-oss-checkpoints:${training}`;
  const cached = key => JSON.parse(localStorage.getItem(key) ?? '[]');
  applyLocations(cached(locationKey), role === 'field' ? cached(tripKey) : []);
  const get = async path => {
    const response = await staffFetch(`/api/${path}?training=${training}`, {
      signal: AbortSignal.timeout(8000)
    });
    if (!response.ok) throw new Error();
    return response.json();
  };
  try {
    const [checkpoints, trips] = await Promise.all([get('checkpoints'), role === 'field' ? get('trips') : []]);
    if (request !== tripRequest || training !== activeTraining || role !== staff?.role) return;
    localStorage.setItem(locationKey, JSON.stringify(checkpoints));
    if (role === 'field') localStorage.setItem(tripKey, JSON.stringify(trips));
    applyLocations(checkpoints, trips);
    setText(byId('trip-status'), '');
  } catch {
    if (request === tripRequest && role === staff?.role) {
      setText(byId('trip-status'), m("端末に保存した地点一覧を表示中"));
    }
  }
}
byId('checkpoint').onchange = event => {
  localStorage.setItem(checkpointKey(), event.currentTarget.value);
  stopCamera();
  setText(byId('scan-result'), '');
};
byId('reload-trips').onclick = loadLocations;
byId('device-form').onsubmit = event => {
  event.preventDefault();
  deviceName = byId('device-name').value.trim();
  localStorage.setItem(deviceNameKey, deviceName);
  setText(byId('device-status'), deviceName ? m("記録端末：{0}", [deviceName]) : m("端末名を解除しました"));
  void sync();
};
byId('new-checkpoint').onsubmit = async event => {
  event.preventDefault();
  const input = byId('checkpoint-name');
  const name = input.value.trim();
  const training = activeTraining;
  const status = byId('checkpoint-status');
  const button = event.submitter;
  if (!name) {
    setText(status, m("地点名を入力してください"));
    return;
  }
  button.disabled = true;
  try {
    const response = await staffFetch('/api/checkpoints', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        training,
        name
      }),
      signal: AbortSignal.timeout(8000)
    });
    if (training !== activeTraining || staff?.role !== 'hq') return;
    if (response.status === 409) {
      setText(status, m("同じ名前の通過地点があります"));
      void refresh();
      return;
    }
    if (!response.ok) throw new Error();
    input.value = '';
    setText(status, m("通過地点を登録しました"));
    void refresh();
  } catch {
    if (training === activeTraining) setText(status, m("登録結果を確認できません。管理画面一覧を更新してください"));
  } finally {
    button.disabled = false;
  }
};
byId('new-trip').onsubmit = async event => {
  event.preventDefault();
  const training = activeTraining;
  const form = event.currentTarget;
  const button = event.submitter;
  const status = byId('new-trip-status');
  const fields = Object.fromEntries(new FormData(form));
  if (Object.values(fields).some(value => !value.trim())) {
    setText(status, m("便名、乗車地点、到着先を入力してください"));
    return;
  }
  button.disabled = true;
  try {
    const response = await staffFetch('/api/trips', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        training,
        ...fields
      }),
      signal: AbortSignal.timeout(8000)
    });
    if (training !== activeTraining) return;
    if (response.status === 409) {
      setText(status, m("このイベントには同じ便名があります"));
      void refresh();
      return;
    }
    if (!response.ok) throw new Error();
    form.reset();
    setText(status, m("輸送便を登録しました"));
    void refresh();
  } catch {
    if (training === activeTraining) setText(status, m("登録結果を確認できません。管理画面一覧を更新してください"));
  } finally {
    button.disabled = false;
  }
};
const rejectedTrainingIds = new Set();
function isTrainingClosed(id) {
  return rejectedTrainingIds.has(id) || Boolean(trainings.find(training => training.id === id)?.closed);
}
function updateTrainingClosure() {
  const training = trainings.find(item => item.id === activeTraining);
  const closed = Boolean(training?.closed);
  const status = byId('training-closure-status');
  status.hidden = !closed || !staff;
  setText(status, closed ? m("終了済み{0}。中央への新規送信は停止しています", [typeof training.closed === 'number' ? m("（{0}）", [time(training.closed)]) : '']) : '');
  byId('reopen-training').hidden = staff?.role !== 'hq' || !activeTraining || !closed;
  byId('close-training').hidden = staff?.role !== 'hq' || !activeTraining || closed;
  byId('issue-button').disabled = staff?.role !== 'field' || closed;
  const canPass = passageRoles.includes(staff?.role) && !closed;
  byId('scan-submit').disabled = !canPass;
  byId('camera').disabled = !canPass || !navigator.mediaDevices?.getUserMedia;
  if (closed && activeCamera?.view === 'passage') stopCamera();
}
async function applyClosedResponse(response, training) {
  if (response.status !== 409) return false;
  const data = await response.clone().json().catch(() => null);
  if (data?.error !== 'training_closed') return false;
  const id = data.training ?? training;
  rejectedTrainingIds.add(id);
  const item = trainings.find(entry => entry.id === id);
  if (item && !item.closed) {
    item.closed = true;
    localStorage.setItem(trainingCacheKey, JSON.stringify(trainings));
    renderTrainings();
  }
  return true;
}
byId('reopen-training').onclick = async event => {
  const training = activeTraining;
  const owner = staff;
  const button = event.currentTarget;
  if (owner?.role !== 'hq' || !window.confirm(m("イベントを再開し、端末に残った記録の送信を受け付けますか？"))) return;
  button.disabled = true;
  try {
    const response = await staffFetch('/api/training-closure', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        training,
        action: 'reopen'
      }),
      signal: AbortSignal.timeout(8000)
    });
    if (!response.ok) throw new Error();
    const updated = await response.json();
    if (owner !== staff) return;
    rejectedTrainingIds.delete(training);
    trainings = trainings.map(item => item.id === updated.id ? updated : item);
    localStorage.setItem(trainingCacheKey, JSON.stringify(trainings));
    renderTrainings();
  } catch {
    if (owner === staff) setText(byId('training-status'), m("再開結果を確認できません。イベント一覧を更新してください"));
  } finally {
    button.disabled = false;
  }
};
byId('close-training').onclick = async event => {
  const button = event.currentTarget;
  const training = activeTraining;
  const current = trainings.find(item => item.id === training);
  if (!current || current.closed || !window.confirm(m("「{0}」を終了しますか？ 端末の同期が済んでいることを確認してください。", [current.name]))) return;
  button.disabled = true;
  try {
    const response = await staffFetch('/api/training-closure', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        training
      }),
      signal: AbortSignal.timeout(8000)
    });
    if (!response.ok) throw new Error();
    const updated = await response.json();
    if (staff?.role !== 'hq') return;
    trainings = trainings.map(item => item.id === updated.id ? updated : item);
    localStorage.setItem(trainingCacheKey, JSON.stringify(trainings));
    renderTrainings();
  } catch {
    if (training === activeTraining) setText(byId('training-status'), m("終了結果を確認できません。イベント一覧を更新してください"));
  } finally {
    button.disabled = false;
  }
};
// Keep the export zone independent of UI language and the device timezone.
const csvTimezone = byId('csv-timezone');
const csvZones = [...new Set(['Asia/Tokyo', 'UTC', ...(Intl.supportedValuesOf?.('timeZone') ?? [])])];
csvTimezone.replaceChildren(...csvZones.map(zone => new Option(zone === 'Asia/Tokyo' ? 'Asia/Tokyo (JST)' : zone, zone)));
csvTimezone.value = 'Asia/Tokyo';
csvTimezone.addEventListener('change', updateCsvLink);
function updateCsvLink() {
  byId('export-csv').href = `/api/summary.csv?training=${encodeURIComponent(activeTraining)}&lang=${getLanguage()}&timezone=${encodeURIComponent(csvTimezone.value)}`;
}
window.addEventListener('languagechange', updateCsvLink);

function renderTrainings() {
  const selector = byId('training');
  const available = trainings.filter(training => canUseTraining(staff, training.id));
  selector.replaceChildren(...available.map(({
    id,
    name
  }) => translatedOption(m("{0}{1}", [id === originalTraining.id && name === originalTraining.name ? m('初回イベント') : name, isTrainingClosed(id) ? m("（終了済み）") : '']), id)));
  if (!available.length) selector.add(translatedOption(m("選択できるイベントがありません"), ''));
  selector.disabled = !available.length;
  selector.value = activeTraining;
  const trainingId = byId('training-id');
  trainingId.hidden = staff?.role !== 'hq' || !activeTraining;
  setText(trainingId, trainingId.hidden ? '' : m("イベントID {0}", [activeTraining]));
  updateCsvLink();
  updateTrainingClosure();
}
function ensureTrainingSelection() {
  const previous = activeTraining;
  const allowed = trainings.filter(training => canUseTraining(staff, training.id));
  if (!allowed.some(training => training.id === previous)) selectTraining(allowed[0]?.id ?? '');
  renderTrainings();
  if (!activeTraining) {
    for (const tab of document.querySelectorAll('[data-view]')) byId(tab.dataset.view).hidden = true;
    byId('audit-overview').hidden = true;
  } else {
    byId('audit-overview').hidden = !canViewAudit(staff.role);
    if (!previous) document.querySelector(`[data-view="${roleViews[staff.role][0]}"]`).click();
  }
}
function selectTraining(id) {
  if (id === activeTraining || id && !canUseTraining(staff, id)) return;
  activeTraining = id;
  clearAttendance();
  resetAudit();
  if (id && canViewAudit(staff?.role) && byId('audit-overview').open) void refreshAudit();
  renderDeviceStatus([]);
  byId('checkpoint-list').replaceChildren();
  byId('new-checkpoint').reset();
  setText(byId('checkpoint-status'), '');
  renderTripCounts([]);
  byId('new-trip').reset();
  setText(byId('new-trip-status'), '');
  if (id && passageRoles.includes(staff?.role)) void loadLocations();
  localStorage.setItem(activeTrainingKey, id);
  renderTrainings();
  stopCamera();
  setTagVisible(false);
  byId('restore-tag').hidden = true;
  byId('tag').replaceChildren();
  for (const id of ['issue-result', 'scan-result', 'totals', 'rows', 'summary-status']) {
    byId(id).replaceChildren();
  }
  byId('code').value = '';
  byId('tag-search').value = '';
  historyDialog.close();
  filterTags();
  lastSummaryAt = undefined;
  summaryRequest++;
  if (id && !byId('summary').hidden) void refresh();
}
async function loadTrainings() {
  const request = ++trainingRequest;
  const status = byId('training-status');
  try {
    const response = await staffFetch('/api/trainings', {
      signal: AbortSignal.timeout(8000)
    });
    if (!response.ok) throw new Error();
    const updated = await response.json();
    if (request !== trainingRequest) return;
    for (const training of updated) {
      if (!training.closed) rejectedTrainingIds.delete(training.id);
    }
    trainings = updated;
    localStorage.setItem(trainingCacheKey, JSON.stringify(trainings));
    ensureTrainingSelection();
    setText(status, activeTraining ? '' : m("担当するイベントが設定されていません"));
    if (byId('staff-management').open && !managingStaff) void refreshStaffAccounts();
  } catch {
    if (request === trainingRequest) setText(status, m("保存済みのイベント一覧を表示中"));
  }
}
const managedAccount = byId('managed-account');
const managedAccounts = new Map();
let managingStaff = false;
let managementRequest = 0;
let accountsLoaded = false;
function canManageStaff(account) {
  return account?.role === 'hq' && !account.trainings;
}
function hideStaffCode() {
  byId('issued-staff-code').replaceChildren();
  byId('issued-staff-code').hidden = true;
}
let staffRevision = 0;
let staffDraft;
function resetStaffManagement() {
  staffDraft = undefined;
  managementRequest++;
  accountsLoaded = false;
  managedAccounts.clear();
  hideStaffCode();
  byId('manage-staff-form').reset();
  managedAccount.replaceChildren(translatedOption(m("新しい担当者"), ''));
  byId('managed-trainings').replaceChildren();
  setText(byId('staff-management-status'), '');
  byId('staff-audit').open = false;
  byId('staff-audit-rows').replaceChildren();
  setText(byId('staff-audit-status'), '');
  byId('save-staff').disabled = true;
  byId('rotate-staff').hidden = true;
  byId('disable-staff').hidden = true;
}
function managedSelection() {
  const account = managedAccounts.get(managedAccount.value);
  const disabled = !accountsLoaded || Boolean(account?.disabled || account?.id === staff?.id);
  const id = byId('managed-id');
  id.value = account?.id ?? '';
  id.readOnly = Boolean(account);
  byId('managed-role').value = account?.role ?? 'field';
  byId('managed-role').disabled = Boolean(account);
  const all = byId('managed-all');
  all.checked = account?.trainings === null;
  all.disabled = disabled;
  const selected = account ? new Set(account.trainings ?? []) : new Set([activeTraining]);
  const labels = trainings.map(training => {
    const label = document.createElement('label');
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.value = training.id;
    checkbox.checked = selected.has(training.id);
    label.append(checkbox, ' ', training.name);
    return label;
  });
  byId('managed-trainings').replaceChildren(...labels);
  byId('managed-trainings').hidden = all.checked;
  setText(byId('save-staff'), account ? m("担当イベントを保存") : m("担当者を追加"));
  byId('save-staff').disabled = disabled;
  for (const id of ['rotate-staff', 'disable-staff']) byId(id).hidden = !account || disabled;
}
const staffAuditLabels = {
  create: m("担当者追加"),
  scope: m("担当イベント変更"),
  rotate: m("ログインコード再発行"),
  disable: m("担当者失効")
};
function renderStaffAudit(entries) {
  const body = byId('staff-audit-rows');
  body.replaceChildren();
  const names = new Map(trainings.map(training => [training.id, training.name]));
  for (const entry of entries) {
    const row = body.insertRow();
    let scope = '—';
    if (entry.action === 'create' || entry.action === 'scope') {
      scope = entry.trainings === null ? m("全イベント") : joinMessages(entry.trainings.map(id => names.get(id) ?? id), '、') || m("なし");
    }
    for (const value of [time(entry.at), entry.actor, staffAuditLabels[entry.action] ?? entry.action, m("{0}（{1}）", [entry.target, roleLabels[entry.role]]), scope]) setText(row.insertCell(), value);
  }
  setText(byId('staff-audit-status'), entries.length ? '' : m("操作履歴はありません"));
}
async function refreshStaffAccounts(preferred = managedAccount.value) {
  if (!canManageStaff(staff)) return;
  const request = ++managementRequest;
  const status = byId('staff-management-status');
  try {
    const response = await staffFetch('/api/staff', {
      signal: AbortSignal.timeout(8000)
    });
    if (!response.ok) throw new Error();
    const {
      accounts,
      audit,
      revision
    } = await response.json();
    if (request !== managementRequest) return;
    staffRevision = revision;
    staffDraft = undefined;
    renderStaffAudit(audit);
    managedAccounts.clear();
    for (const account of accounts) managedAccounts.set(account.id, account);
    accountsLoaded = true;
    managedAccount.replaceChildren(translatedOption(m("新しい担当者"), ''), ...accounts.map(account => translatedOption(m("{0}（{1}{2}）", [account.id, roleLabels[account.role], account.disabled ? m("・失効済み") : '']), account.id)));
    managedAccount.value = managedAccounts.has(preferred) ? preferred : '';
    managedSelection();
    setText(status, managedAccount.value === staff?.id ? m("ログイン中の自分自身はこの画面で変更できません") : '');
  } catch {
    if (request === managementRequest) setText(status, m("担当者一覧を取得できません"));
  }
}
async function changeStaffAccount(action, button) {
  if (managingStaff || !canManageStaff(staff)) return;
  const id = byId('managed-id').value.trim();
  const status = byId('staff-management-status');
  if (!memberIdPattern.test(id)) {
    setText(status, m("担当者IDは半角英数字、ハイフン、アンダースコアで入力してください"));
    return;
  }
  if (action === 'disable' && !window.confirm(m("{0} を失効させますか？", [id]))) return;
  if (action === 'rotate' && !window.confirm(m("{0} の現在のログインコードとセッションを無効にしますか？", [id]))) return;
  hideStaffCode();
  const owner = staff;
  const scope = byId('managed-all').checked ? null : [...byId('managed-trainings').querySelectorAll('input:checked')].map(control => control.value);
  const payload = {
    action,
    id,
    role: byId('managed-role').value,
    trainings: scope,
    expected: staffRevision
  };
  const key = JSON.stringify(payload);
  if (staffDraft?.key !== key) staffDraft = {
    key,
    request: crypto.randomUUID()
  };
  payload.request = staffDraft.request;
  managingStaff = true;
  button.disabled = true;
  try {
    const response = await staffFetch('/api/staff', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(8000)
    });
    if (owner !== staff || !byId('staff-management').open) return;
    if (!response.ok) {
      setText(status, response.status === 409 ? m("担当者設定が変更されています。入力を控え、担当者一覧を更新して確認してください") : m("設定内容または担当者管理の権限を確認してください"));
      return;
    }
    const {
      code,
      replayed
    } = await response.json();
    await refreshStaffAccounts(id);
    if (owner !== staff || !byId('staff-management').open) return;
    setText(status, action === 'disable' ? m("担当者を失効しました") : m("担当者の設定を保存しました"));
    if (replayed && ['create', 'rotate'].includes(action)) setText(status, m("前の要求は保存済みです。コードは再表示できないため、必要なら再発行してください"));
    if (code) {
      const output = byId('issued-staff-code');
      setText(output, m("{0} のログインコード（今回のみ表示） {1}", [id, code]));
      output.hidden = false;
    }
  } catch {
    if (owner === staff) setText(status, m("更新結果を確認できません。担当者一覧を更新してください"));
  } finally {
    managingStaff = false;
    const selected = managedAccounts.get(managedAccount.value);
    button.disabled = Boolean(selected?.disabled || selected?.id === staff?.id);
  }
}
byId('staff-management').ontoggle = () => {
  if (byId('staff-management').open) void refreshStaffAccounts();else {
    managementRequest++;
    hideStaffCode();
  }
};
byId('refresh-staff').onclick = () => {
  hideStaffCode();
  void refreshStaffAccounts();
};
managedAccount.onchange = () => {
  hideStaffCode();
  managedSelection();
};
byId('managed-all').onchange = event => {
  byId('managed-trainings').hidden = event.currentTarget.checked;
};
byId('manage-staff-form').onsubmit = event => {
  event.preventDefault();
  void changeStaffAccount(managedAccount.value ? 'scope' : 'create', event.submitter);
};
byId('rotate-staff').onclick = event => void changeStaffAccount('rotate', event.currentTarget);
byId('disable-staff').onclick = event => void changeStaffAccount('disable', event.currentTarget);
byId('training').onchange = event => selectTraining(event.currentTarget.value);
byId('reload-trainings').onclick = loadTrainings;
byId('new-training').onsubmit = async event => {
  event.preventDefault();
  const button = event.submitter;
  const input = byId('training-name');
  const status = byId('create-status');
  const name = input.value.trim();
  if (!name) {
    setText(status, m("イベントの名前を入力してください"));
    return;
  }
  button.disabled = true;
  try {
    const response = await staffFetch('/api/trainings', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        name
      }),
      signal: AbortSignal.timeout(8000)
    });
    if (!response.ok) throw new Error();
    const training = await response.json();
    trainingRequest++;
    trainings = [training, ...trainings.filter(item => item.id !== training.id)];
    localStorage.setItem(trainingCacheKey, JSON.stringify(trainings));
    selectTraining(training.id);
    if (byId('staff-management').open) void refreshStaffAccounts();
    input.value = '';
    setText(status, m("新しいイベントを開始しました"));
  } catch {
    setText(status, m("作成結果を確認できません。イベント一覧を更新してください"));
  } finally {
    button.disabled = false;
  }
};
document.querySelectorAll('[data-view]').forEach(button => {
  button.onclick = () => {
    const view = button.dataset.view;
    if (!activeTraining || !roleViews[staff?.role]?.includes(view)) return;
    if (activeCamera?.view !== view) stopCamera();
    document.querySelectorAll('[data-view]').forEach(tab => {
      const active = tab === button;
      tab.setAttribute('aria-pressed', String(active));
      byId(tab.dataset.view).hidden = !active;
    });
    if (view === 'summary') void refresh();
    if (view === 'passage') {
      void loadLocations();
      if (matchMedia('(pointer: fine)').matches) byId('code').focus();
    }
  };
});
byId('retry').onclick = sync;
byId('refresh').onclick = refresh;
function setStaff(next, message = '') {
  const changed = staff?.id !== next?.id || staff?.role !== next?.role || JSON.stringify(staff?.trainings ?? null) !== JSON.stringify(next?.trainings ?? null);
  if (changed || staff?.expires !== next?.expires) staff = next;
  clearTimeout(expiryTimer);
  if (next) {
    localStorage.setItem(staffCacheKey, JSON.stringify(next));
    expiryTimer = setTimeout(() => setStaff(undefined, m("記録可能な期限が切れました。未送信記録は端末に保持しています")), Math.max(0, recordingDeadline(next) - Date.now()));
  } else {
    localStorage.removeItem(staffCacheKey);
  }
  setText(byId('auth-status'), message);
  byId('sign-in').hidden = Boolean(next);
  byId('staff-tools').hidden = !next;
  byId('audit-overview').hidden = !activeTraining || !canViewAudit(next?.role);
  byId('new-training').hidden = Boolean(next?.trainings);
  byId('staff-management').hidden = !canManageStaff(next);
  setText(byId('signed-in-as'), next ? m("{0}（{1}）", [next.id, roleLabels[next.role]]) : '');
  const field = next?.role === 'field';
  byId('issue-button').disabled = !field;
  const canPass = passageRoles.includes(next?.role);
  byId('device-settings').hidden = !canPass;
  byId('scan-submit').disabled = !canPass;
  byId('camera').disabled = !canPass || !navigator.mediaDevices?.getUserMedia;
  updateTrainingClosure();
  byId('retry').hidden = !recordingRoles.includes(next?.role);
  byId('sync-status').hidden = byId('retry').hidden;
  document.querySelectorAll('[data-view]').forEach(tab => {
    tab.hidden = !roleViews[next?.role]?.includes(tab.dataset.view);
  });
  if (changed) {
    clearAttendance();
    resetStaffManagement();
    byId('staff-management').open = false;
    resetAudit();
    byId('audit-overview').open = false;
    renderDeviceStatus([]);
    stopCamera();
    renderTripCounts([]);
    tripRequest++;
    historyDialog.close();
    historyRequest++;
    summaryRequest++;
    lastSummaryAt = undefined;
    byId('checkpoint-list').replaceChildren();
    setText(byId('checkpoint-status'), '');
    for (const id of ['tag', 'rows', 'totals', 'summary-status', 'issue-result', 'scan-result', 'history-events']) {
      byId(id).replaceChildren();
    }
    setTagVisible(false);
    byId('restore-tag').hidden = true;
    byId('code').value = '';
    byId('tag-search').value = '';
    filterTags();
    if (next) {
      ensureTrainingSelection();
      if (activeTraining) document.querySelector(`[data-view="${roleViews[next.role][0]}"]`).click();
    }
  }
}
async function checkSession(retrySync = true) {
  const request = ++sessionRequest;
  try {
    const response = await fetch('/api/session', {
      signal: AbortSignal.timeout(8000)
    });
    if (request !== sessionRequest) return;
    if (response.status === 401) {
      setStaff(undefined, staff ? m("ログインを確認できません。未送信記録は端末に保持しています") : '');
      return;
    }
    if (!response.ok) throw new Error();
    const current = await response.json();
    if (request !== sessionRequest) return;
    setStaff(current);
    if (activeTraining && passageRoles.includes(current.role) && !byId('passage').hidden) void loadLocations();
    void loadTrainings();
    if (retrySync) void sync();
  } catch {
    if (request !== sessionRequest) return;
    const cached = JSON.parse(localStorage.getItem(staffCacheKey));
    if (canRecordOffline(cached, Date.now())) {
      setStaff(cached, Date.now() >= cached.expires ? m("ログイン期限後のオフライン記録中。同期には同じ担当者で再ログインしてください") : m("オフラインで作業中"));
      void sync();
    } else {
      setText(byId('auth-status'), m("中央サーバーへの接続を確認してください"));
    }
  }
}
const loginForm = byId('login-form');
loginForm.onsubmit = async event => {
  event.preventDefault();
  const button = event.submitter;
  const code = byId('staff-code');
  const status = byId('auth-status');
  sessionRequest++;
  button.disabled = true;
  try {
    const response = await fetch('/api/login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        id: byId('staff-id').value.trim(),
        code: code.value
      }),
      signal: AbortSignal.timeout(8000)
    });
    if (response.status === 503) {
      setText(status, m("Macで担当者アカウントの初期設定を行ってください"));
      return;
    }
    if (response.status === 401) {
      setText(status, m("担当者IDまたはログインコードを確認してください"));
      code.focus();
      return;
    }
    if (!response.ok) throw new Error();
    setStaff(await response.json());
    document.querySelector('#staff-tools section:not([hidden]) h1')?.focus();
    void loadTrainings();
    void sync();
  } catch {
    setText(status, m("中央サーバーに接続できません"));
  } finally {
    code.value = '';
    button.disabled = false;
  }
};
byId('logout').onclick = async event => {
  const button = event.currentTarget;
  button.disabled = true;
  sessionRequest++;
  try {
    const response = await fetch('/api/logout', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      signal: AbortSignal.timeout(8000)
    });
    if (!response.ok) throw new Error();
    setStaff(undefined, m("ログアウトしました"));
    byId('staff-id').focus();
  } catch {
    setText(byId('auth-status'), m("接続を確認してからログアウトしてください"));
  } finally {
    button.disabled = false;
  }
};
window.addEventListener('storage', event => {
  if (event.key === staffCacheKey && event.newValue !== JSON.stringify(staff)) void checkSession();
});
window.addEventListener('online', () => { void checkSession(); });
window.addEventListener('pagehide', stopCamera);
setInterval(() => void sync(), 15000);
async function setupOffline() {
  const status = byId('offline-status');
  setText(status, m("オフライン起動を準備中"));
  try {
    await navigator.serviceWorker.register('/sw.js');
    await navigator.serviceWorker.ready;
    setText(status, m("この端末でオフライン起動を準備済み"));
  } catch {
    setText(status, m("オフライン起動を準備できませんでした"));
  }
}
try {
  device = localStorage.getItem('transchecker-oss-device') || crypto.randomUUID();
  localStorage.setItem('transchecker-oss-device', device);
  deviceName = localStorage.getItem(deviceNameKey) ?? '';
  byId('device-name').value = deviceName;
  if (deviceName) setText(byId('device-status'), m("記録端末：{0}", [deviceName]));
  trainings = JSON.parse(localStorage.getItem(trainingCacheKey)) ?? [originalTraining];
  const savedTraining = localStorage.getItem(activeTrainingKey);
  if (trainings.some(training => training.id === savedTraining)) activeTraining = savedTraining;
  renderTrainings();
  database = await openDatabase();
  loginForm.querySelector('button').disabled = false;
  void setupOffline();
  void checkSession();
} catch {
  setText(byId('sync-status'), m("端末を準備できません。HTTPSまたはlocalhostと、ブラウザの保存設定を確認してください"));
}
