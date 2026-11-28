// In-app camera. Taking photos inside the app (instead of handing over to the phone's camera
// app) means the phone can't close the journal in the background while the camera is open —
// which was losing the photo and the unsaved entry.
const Cam = (() => {
  const $ = (s) => document.querySelector(s);
  let stream = null, track = null, onShot = null, single = false, shots = 0, facing = 'environment', busy = false, thumbURL = null;

  const supported = () => !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);

  function stop() {
    if (stream) stream.getTracks().forEach(t => t.stop());
    stream = null; track = null;
    const v = $('#camVideo'); if (v) v.srcObject = null;
  }

  async function start() {
    stop();
    stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: facing }, width: { ideal: 4032 }, height: { ideal: 3024 } },
    });
    track = stream.getVideoTracks()[0];
    const v = $('#camVideo');
    v.srcObject = stream;
    await v.play().catch(() => {});
    $('#camVideo').classList.toggle('mirror', facing === 'user');
  }

  // Returns true if the in-app camera opened; false means the caller should use the phone's camera.
  async function open(cb, { title = 'Photo', one = false } = {}) {
    if (!supported()) return false;
    onShot = cb; single = one; shots = 0;
    $('#camTitle').textContent = title;
    $('#camCount').textContent = '';
    $('#camDone').hidden = true;
    setThumb(null);
    $('#cam').hidden = false;
    document.documentElement.classList.add('cam-open');
    try { await start(); return true; }
    catch (e) { close(); return false; }
  }

  function close() {
    stop();
    $('#cam').hidden = true;
    document.documentElement.classList.remove('cam-open');
    setThumb(null);
    onShot = null;
  }

  function setThumb(blob) {
    if (thumbURL) URL.revokeObjectURL(thumbURL);
    thumbURL = blob ? URL.createObjectURL(blob) : null;
    $('#camThumb').style.backgroundImage = thumbURL ? `url(${thumbURL})` : '';
  }

  async function grab() {
    // Full-resolution still where the browser supports it (Android Chrome), else the video frame.
    if ('ImageCapture' in window && track) {
      try { const b = await new ImageCapture(track).takePhoto(); if (b && b.size) return b; } catch (e) { /* fall back */ }
    }
    const v = $('#camVideo');
    const w = v.videoWidth, h = v.videoHeight;
    if (!w || !h) throw new Error('Camera not ready');
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const g = c.getContext('2d');
    if (facing === 'user') { g.translate(w, 0); g.scale(-1, 1); }
    g.drawImage(v, 0, 0, w, h);
    return new Promise((res, rej) => c.toBlob(b => b ? res(b) : rej(new Error('Could not capture')), 'image/jpeg', 0.92));
  }

  async function shoot() {
    if (busy || !onShot) return;
    busy = true;
    const f = $('#camFlash'); f.classList.remove('go'); void f.offsetWidth; f.classList.add('go');
    try {
      const blob = await grab();
      shots++;
      setThumb(blob);
      await onShot(blob);
      if (single) { close(); return; }
      $('#camCount').textContent = `${shots} photo${shots > 1 ? 's' : ''}`;
      $('#camDone').hidden = false;
    } catch (e) {
      toast('Could not take the photo — try again', 3000);
    } finally { busy = false; }
  }

  function wire(useSystemCamera) {
    $('#camShutter').addEventListener('click', shoot);
    $('#camClose').addEventListener('click', close);
    $('#camDone').addEventListener('click', close);
    $('#camFlip').addEventListener('click', async () => {
      facing = facing === 'environment' ? 'user' : 'environment';
      try { await start(); } catch (e) { toast('Could not switch camera'); }
    });
    $('#camSystem').addEventListener('click', () => { close(); useSystemCamera(); });
    // stop the camera if the app is put in the background
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden' && stream) close(); });
  }

  return { open, close, wire, supported };
})();
