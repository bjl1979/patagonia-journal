// In-app camera. Taking photos inside the app (instead of handing over to the phone's camera
// app) means the phone can't close the journal in the background while the camera is open —
// which was losing the photo and the unsaved entry.
const Cam = (() => {
  const $ = (s) => document.querySelector(s);
  let stream = null, track = null, onShot = null, single = false, shots = 0, facing = 'environment', busy = false, thumbURL = null;
  // Zoom: the camera's own zoom where the phone offers it (most Android phones), otherwise a digital
  // zoom that crops the centre of the picture (iPhone). Pinch or tap 1× / 2× / 5×.
  let zoom = 1, zMin = 1, zMax = 5, hwZoom = false;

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
    const caps = track.getCapabilities ? track.getCapabilities() : {};
    hwZoom = !!(caps.zoom && caps.zoom.max > caps.zoom.min);
    zMin = hwZoom ? Math.max(1, caps.zoom.min) : 1;
    zMax = hwZoom ? Math.min(caps.zoom.max, 10) : 5;
    zoom = zMin;
    await setZoom(zMin);
  }

  async function setZoom(z) {
    zoom = Math.min(zMax, Math.max(zMin, z));
    const v = $('#camVideo');
    if (hwZoom && track) {
      try { await track.applyConstraints({ advanced: [{ zoom }] }); } catch (e) { /* ignore */ }
      v.style.transform = facing === 'user' ? 'scaleX(-1)' : '';
    } else {
      v.style.transform = `scale(${zoom})${facing === 'user' ? ' scaleX(-1)' : ''}`;
    }
    $('#camZoomLabel').textContent = (zoom < 10 ? zoom.toFixed(1).replace(/\.0$/, '') : Math.round(zoom)) + '×';
    $('#camZoomLabel').classList.toggle('on', zoom > zMin + 0.05);
    document.querySelectorAll('#camZooms button').forEach(b => {
      const z0 = +b.dataset.z; b.hidden = z0 > zMax + 0.01; b.classList.toggle('on', Math.abs(z0 - zoom) < 0.15);
    });
  }

  // Returns true if the in-app camera opened; false means the caller should use the phone's camera.
  async function open(cb, { title = 'Photo', one = false } = {}) {
    if (!supported()) return false;
    onShot = cb; single = one; shots = 0;
    $('#camTitle').textContent = title;
    $('#camCount').textContent = '';
    $('#camDone').hidden = true;
    zoom = 1; $('#camVideo').style.transform = '';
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
    if ('ImageCapture' in window && track && (hwZoom || zoom <= 1.01)) {
      try { const b = await new ImageCapture(track).takePhoto(); if (b && b.size) return b; } catch (e) { /* fall back */ }
    }
    const v = $('#camVideo');
    const w = v.videoWidth, h = v.videoHeight;
    if (!w || !h) throw new Error('Camera not ready');
    const z = hwZoom ? 1 : zoom;                       // digital zoom: keep the centre of the frame
    const cw = Math.round(w / z), ch = Math.round(h / z), sx = Math.round((w - cw) / 2), sy = Math.round((h - ch) / 2);
    const c = document.createElement('canvas'); c.width = cw; c.height = ch;
    const g = c.getContext('2d');
    if (facing === 'user') { g.translate(cw, 0); g.scale(-1, 1); }
    g.drawImage(v, sx, sy, cw, ch, 0, 0, cw, ch);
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
    // zoom buttons
    document.querySelectorAll('#camZooms button').forEach(b => b.addEventListener('click', () => setZoom(+b.dataset.z)));
    // pinch to zoom the camera — never the page
    const cam = $('#cam');
    let pinch0 = 0, zoom0 = 1, raf = 0;
    const dist = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
    cam.addEventListener('touchstart', (e) => { if (e.touches.length === 2) { pinch0 = dist(e.touches); zoom0 = zoom; e.preventDefault(); } }, { passive: false });
    cam.addEventListener('touchmove', (e) => {
      if (e.touches.length === 2 && pinch0) {
        e.preventDefault();
        const z = zoom0 * dist(e.touches) / pinch0;
        cancelAnimationFrame(raf); raf = requestAnimationFrame(() => setZoom(z));
      } else if (e.touches.length > 1) e.preventDefault();
    }, { passive: false });
    cam.addEventListener('touchend', (e) => { if (e.touches.length < 2) pinch0 = 0; });
    // iPhone: stop Safari's own pinch-zoom while the camera is open
    for (const ev of ['gesturestart', 'gesturechange', 'gestureend'])
      document.addEventListener(ev, (e) => { if (!cam.hidden) e.preventDefault(); }, { passive: false });
    // stop the camera if the app is put in the background
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden' && stream) close(); });
  }

  return { open, close, wire, supported };
})();
