/* global React */
/* =====================================================
   amrit.os ADMIN — image slot and crop window
   Drag to move, slider or wheel to resize. The frame is what gets saved, in one of
   the shapes the slot allows. The image may be smaller than the frame; a background
   colour can fill what is left, and shows through a transparent image as well.
   ===================================================== */
const { useState, useRef, useEffect, useLayoutEffect } = React;

const CROP_STAGE_H = 340;
const CROP_MIN = 0.2;  // of the size at which the whole image fits the frame
const CROP_BACKGROUNDS = ['#ffffff', '#000000', '#14160f', '#c8e856'];

/* The average colour along the edges of an image, or null: a background it blends into. */
function edgeColour(img, box) {
  try {
    const n = 24;
    const canvas = document.createElement('canvas');
    canvas.width = n; canvas.height = n;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const { naturalWidth: w, naturalHeight: h } = img;
    ctx.drawImage(img, box.x * w, box.y * h, box.w * w, box.h * h, 0, 0, n, n);
    const { data } = ctx.getImageData(0, 0, n, n);
    const sum = [0, 0, 0];
    let count = 0;
    for (let i = 0; i < n * n; i += 1) {
      const [x, y] = [i % n, Math.floor(i / n)];
      const isEdge = x === 0 || y === 0 || x === n - 1 || y === n - 1;
      if (!isEdge || data[i * 4 + 3] < 250) continue;
      count += 1;
      for (let c = 0; c < 3; c += 1) sum[c] += data[i * 4 + c];
    }
    return count ? '#' + sum.map((v) => Math.round(v / count).toString(16).padStart(2, '0')).join('') : null;
  } catch (e) { return null; }
}

/* `shapes`: [{ id, label, w, h }]. `onSave(dataUrl)`.
   `isFolder`: for a picture on a folder, which is shown without its blank edges. An image without
   a background gets white or black, and one made smaller its own colour, so the size set here stays. */
function CropModal({ src, shapes, isFolder, shape: firstShape, title, outputType = 'image/webp', onCancel, onSave }) {
  const { AdminIcon, Btn } = window.ADMIN_UI;
  const stageRef = useRef(null);
  const imgRef = useRef(null);
  const [stageW, setStageW] = useState(640);
  const [image, setImage] = useState(null);       // { w, h, box, edge }: size without blank edges
  const [shapeId, setShapeId] = useState(firstShape || shapes[0].id);
  const [zoom, setZoom] = useState(1);            // 1: the whole image fits the frame
  const [at, setAt] = useState({ x: 0, y: 0 });   // image centre from the frame centre, in frame widths
  const [picked, setBackground] = useState(null);
  const [saveErr, setSaveErr] = useState(null);

  useLayoutEffect(() => {
    const el = stageRef.current;
    if (!el) return undefined;
    const measure = () => setStageW(el.clientWidth);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const auto = isFolder && image ? image.backdrop || (zoom < 1 ? image.edge : null) : null;
  const background = picked || auto;

  /* ---------- geometry ---------- */
  const shape = shapes.find(({ id }) => id === shapeId) || shapes[0];
  const target = (() => {
    if (shape.id !== 'original' || !image) return { w: shape.w, h: shape.h };
    const scale = Math.min(1, shape.w / image.w, shape.h / image.h);
    return { w: Math.max(1, Math.round(image.w * scale)), h: Math.max(1, Math.round(image.h * scale)) };
  })();
  const frame = (() => {
    const scale = Math.min((stageW * 0.86) / target.w, (CROP_STAGE_H * 0.86) / target.h);
    const [w, h] = [target.w * scale, target.h * scale];
    return { w, h, x: (stageW - w) / 2, y: (CROP_STAGE_H - h) / 2 };
  })();
  const fit = image ? Math.min(frame.w / image.w, frame.h / image.h) : 1;
  const fill = image ? Math.max(frame.w / image.w, frame.h / image.h) / fit : 1;
  const maxZoom = fill * 4;
  const [dw, dh] = image ? [image.w * fit * zoom, image.h * fit * zoom] : [0, 0];
  // A larger image always covers the frame, and a smaller one always stays inside it.
  const place = (p) => {
    const keep = (value, room) => Math.min(room, Math.max(-room, value));
    return { x: keep(p.x, Math.abs(frame.w - dw) / 2 / frame.w), y: keep(p.y, Math.abs(frame.h - dh) / 2 / frame.w) };
  };
  const centre = place(at);
  const left = frame.x + frame.w / 2 + centre.x * frame.w - dw / 2;
  const top = frame.y + frame.h / 2 + centre.y * frame.w - dh / 2;
  const hasGaps = !!image && (dw < frame.w - 1 || dh < frame.h - 1);

  // What is in the middle of the frame stays there.
  const zoomTo = (next) => {
    const value = Math.min(maxZoom, Math.max(CROP_MIN, next));
    setAt({ x: centre.x * (value / zoom), y: centre.y * (value / zoom) });
    setZoom(value);
  };
  // Each shape starts filled, unless that would cut much off.
  useEffect(() => { setZoom(fill <= 1.5 ? fill : 1); setAt({ x: 0, y: 0 }); }, [image, shapeId]);

  const onImgLoad = (e) => {
    const img = e.currentTarget;
    const box = window.imageBox(img);
    setImage({ w: img.naturalWidth * box.w, h: img.naturalHeight * box.h, box, edge: edgeColour(img, box), backdrop: window.imageBackdrop(img, box) });
  };

  const onPointerDown = (e) => {
    if (!image) return;
    const el = e.currentTarget;
    const from = { x: e.clientX, y: e.clientY };
    el.setPointerCapture(e.pointerId);
    el.classList.add('grabbing');
    const move = (ev) => setAt(place({ x: centre.x + (ev.clientX - from.x) / frame.w, y: centre.y + (ev.clientY - from.y) / frame.w }));
    const up = () => {
      el.classList.remove('grabbing');
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  };

  // React listens passively to the wheel, and then the page behind would scroll.
  const wheel = useRef(null);
  wheel.current = (e) => { if (image) { e.preventDefault(); zoomTo(zoom * Math.exp(-e.deltaY * 0.0015)); } };
  useEffect(() => {
    const el = stageRef.current;
    const onWheel = (e) => wheel.current(e);
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onCancel(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });

  const doSave = () => {
    if (!image) return;
    const canvas = document.createElement('canvas');
    canvas.width = target.w; canvas.height = target.h;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    const draw = (colour) => {
      ctx.clearRect(0, 0, target.w, target.h);
      if (colour) { ctx.fillStyle = colour; ctx.fillRect(0, 0, target.w, target.h); }
      const { naturalWidth: w, naturalHeight: h } = imgRef.current;
      const { box } = image;
      const scale = target.w / frame.w;
      ctx.drawImage(imgRef.current, box.x * w, box.y * h, box.w * w, box.h * h,
        (left - frame.x) * scale, (top - frame.y) * scale, dw * scale, dh * scale);
    };
    try {
      draw(background);
      let url = canvas.toDataURL(outputType, 0.92);
      // A browser that cannot write WebP answers with PNG, which is far bigger for a photo.
      if (outputType === 'image/webp' && !url.startsWith('data:image/webp')) {
        draw(background || '#0c0d0a');
        url = canvas.toDataURL('image/jpeg', 0.92);
      }
      onSave(url);
    } catch (err) {
      // Never pass `src` on instead: it can be an address, and Storage refuses that as an upload.
      setSaveErr(
        (err && err.name === 'SecurityError')
          ? 'Could not read this image back (cross-origin). Use Replace to upload the file again.'
          : ((err && err.message) || 'Could not encode the image.')
      );
    }
  };

  const swatches = [...new Set([image && image.edge, ...CROP_BACKGROUNDS].filter(Boolean))];
  const isCustom = !!background && !swatches.includes(background);
  // The slider is logarithmic, so small and large sizes are as easy to set.
  const toSlider = (value) => Math.log(value / CROP_MIN) / Math.log(maxZoom / CROP_MIN);
  const fromSlider = (value) => CROP_MIN * (maxZoom / CROP_MIN) ** value;

  return (
    <div className="modal-bg" onMouseDown={(e) => { if (e.target.classList.contains('modal-bg')) onCancel(); }}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={title || 'Edit image'} onMouseDown={(e) => e.stopPropagation()}>
        <div className="modal__bar">
          <AdminIcon name="crop" size={14} />
          <span>{title || 'Edit image'}</span>
          <span className="spacer" />
          <button type="button" className="x" onClick={onCancel} aria-label="Close">×</button>
        </div>
        <div className="modal__bd">
          <div ref={stageRef} className="cropstage" onPointerDown={onPointerDown}>
            <span className="cropbadge">{target.w} × {target.h}</span>
            {background && <div className="cropbg" style={{ left: frame.x, top: frame.y, width: frame.w, height: frame.h, background }} />}
            {/* crossOrigin: without it a stored image makes the canvas unreadable. The bucket allows it. */}
            <div className="cropimg" style={image ? { width: dw, height: dh, transform: `translate(${left}px, ${top}px)` } : { opacity: 0 }}>
              <img ref={imgRef} src={src} alt="" draggable={false} onLoad={onImgLoad} crossOrigin="anonymous"
                onError={() => setSaveErr('This image could not be loaded. Use Replace to upload the file again.')}
                style={image ? window.imageBoxStyle(image.box) : undefined} />
            </div>
            {image && <div className="cropframe" style={{ left: frame.x, top: frame.y, width: frame.w, height: frame.h }} />}
          </div>

          <div className="cropctl">
            {shapes.length > 1 && (
              <div className="cropctl__row">
                <span className="cropctl__lbl">Shape</span>
                <div className="seg" role="group" aria-label="Shape">
                  {shapes.map(({ id, label }) => (
                    <button key={id} type="button" data-on={shape.id === id} aria-pressed={shape.id === id} onClick={() => setShapeId(id)}>{label}</button>
                  ))}
                </div>
              </div>
            )}
            <div className="cropctl__row">
              <span className="cropctl__lbl">Size</span>
              <div className="zoomrow cropctl__zoom">
                <input className="rng" type="range" min="0" max="1" step="any" aria-label="Image size" aria-valuetext={`${Math.round(zoom * 100)}%`} value={toSlider(zoom)} disabled={!image}
                  onChange={(e) => zoomTo(fromSlider(Number(e.target.value)))} />
                <span className="lbl">{Math.round(zoom * 100)}%</span>
              </div>
              <Btn sm kind="ghost" onClick={() => { setZoom(1); setAt({ x: 0, y: 0 }); }} disabled={!image}>Fit</Btn>
              <Btn sm kind="ghost" onClick={() => { setZoom(fill); setAt({ x: 0, y: 0 }); }} disabled={!image}>Fill</Btn>
            </div>
            <div className="cropctl__row">
              <span className="cropctl__lbl">Background</span>
              <div className="cropctl__swatches" role="group" aria-label="Background">
                {!auto && <button type="button" className="swatch swatch--none" data-on={!background} aria-pressed={!background} aria-label="No background" title="No background" onClick={() => setBackground(null)} />}
                {swatches.map((colour) => {
                  const name = image && colour === image.edge ? 'Colour from the image' : colour;
                  return <button key={colour} type="button" className="swatch" data-on={background === colour} aria-pressed={background === colour} aria-label={name} title={name} style={{ background: colour }} onClick={() => setBackground(colour)} />;
                })}
                <label className="swatch swatch--pick" data-on={isCustom} title="Choose a colour" style={isCustom ? { background } : undefined}>
                  <input type="color" aria-label="Choose a colour" value={background || '#14160f'} onChange={(e) => setBackground(e.target.value)} />
                </label>
              </div>
            </div>
          </div>
          <p className="helptext cropnote">
            Drag the image to move it. {hasGaps && auto && !picked ? 'The background was picked to suit it, so it keeps this size on the folder.' : hasGaps && !background ? isFolder ? 'On the folder, its own colours fill the sides.' : 'The space around it stays see-through. Pick a background to fill it.' : 'What is inside the frame gets saved.'}
          </p>
          {saveErr && <p className="helptext cropnote" role="alert" style={{ color: 'var(--danger)' }}>{saveErr}</p>}
        </div>
        <div className="modal__ft">
          <span className="helptext mono">{image ? `source ${Math.round(image.w)}×${Math.round(image.h)}` : saveErr ? '' : 'loading…'}</span>
          <span className="spacer" />
          <Btn kind="ghost" onClick={onCancel}>Cancel</Btn>
          <Btn kind="primary" icon="check" onClick={doSave} disabled={!image}>Save image</Btn>
        </div>
      </div>
    </div>
  );
}

/* Logos for a company, from its own website. The owner picks one, and the server stores a copy. */
function LogoFinder({ name, onPick, onClose }) {
  const { AdminIcon, Btn } = window.ADMIN_UI;
  const [query, setQuery] = useState(name || '');
  const [state, setState] = useState({});   // { busy, logos, sites, problem }
  const run = useRef(0);
  const ask = async (action, payload) => {
    let answer;
    try { answer = await window.ADMIN_STORE.Store.automation(action, payload); } catch (e) { answer = null; }
    return answer || { error: 'unreachable', message: 'The server did not answer. Try again.' };
  };
  const problemOf = (answer) => answer.message || 'That did not work. Try again.';
  const save = async (url) => {
    const mine = ++run.current;
    setState((s) => ({ ...s, busy: 'save', saving: url, problem: '' }));
    const answer = await ask('saveLogo', { url });
    if (mine !== run.current) return answer;
    if (answer.error) setState((s) => ({ ...s, busy: '', saving: '', problem: problemOf(answer) }));
    else onPick(answer.url);
    return answer;
  };
  const search = async (text) => {
    const value = text.trim();
    if (!value) return;
    // The address of an image goes straight in.
    if (/^https:\/\/[^/]+\/.+\.(png|jpe?g|webp|gif|svg|ico|avif)([?#].*)?$/i.test(value) || /^https:\/\/encrypted-tbn\d*\.gstatic\.com\//i.test(value)) { save(value); return; }
    const mine = ++run.current;
    setState({ busy: 'search' });
    const answer = await ask('findLogos', { query: value });
    if (mine !== run.current) return;
    setState(answer.error ? { problem: problemOf(answer) } : { logos: answer.logos || [], sites: answer.sites || [] });
  };
  useEffect(() => { search(query); return () => { run.current += 1; }; }, []);
  const { busy, logos, problem, saving } = state;
  return (
    <div className="logofind">
      <form className="logofind__bar" onSubmit={(e) => { e.preventDefault(); search(query); }}>
        <input className="inp" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Company name, website or image link" placeholder="Company name, website or image link" />
        <Btn sm kind="primary" type="submit" icon="search" disabled={!!busy || !query.trim()}>{busy === 'search' ? 'Searching…' : 'Search'}</Btn>
        <button type="button" className="iconbtn" onClick={onClose} title="Close the search" aria-label="Close the search"><AdminIcon name="x" size={14} /></button>
      </form>
      {busy === 'search' && <div className="logofind__grid" aria-hidden="true">{[0, 1, 2, 3].map((i) => <span key={i} className="logofind__wait" />)}</div>}
      {logos && logos.length > 0 && (
        <div className="logofind__grid">
          {logos.map((l) => (
            <button key={l.url} type="button" className="logofind__pick" disabled={!!busy} data-busy={saving === l.url || undefined} onClick={() => save(l.url)}
              title={`Use this logo from ${l.site}`} aria-label={`Use this logo from ${l.site}, ${l.width} by ${l.height}`}>
              <span><img src={l.preview} alt="" /></span>
              <small>{saving === l.url ? 'Saving…' : l.site}</small>
            </button>
          ))}
        </div>
      )}
      <p className="helptext" role={problem ? 'alert' : 'status'} data-tone={problem ? 'error' : undefined}>
        {problem || (logos && !logos.length ? 'No logo found. Try the website address, for example company.com.' : 'Uses no AI credits.')}{' '}
        <a href={'https://www.google.com/search?udm=2&q=' + encodeURIComponent((query.trim() || name || 'company') + ' logo')} target="_blank" rel="noopener noreferrer">Look on Google Images</a>, then paste the image link above.
      </p>
    </div>
  );
}

/* ImageSlot — preview + upload/edit/replace controls for one image.
   The result is uploaded to Firebase Storage and the field stores the download URL (never a
   giant data-URL — that would blow the content doc's 1MB limit). `storageKey` namespaces the
   file, e.g. "projects/rx-thumb".
   `target`: one size, or a list of shapes with `shape` as the first choice.
   `card`: 'folder' or 'gallery' for a large preview on top.
   `card`: also 'logo' (on white, as on the site) or 'row' for one line in a list.
   `findName`: offers a logo search that starts with this name.
   `canRemove`: offers to take the image away. `onChange(url)`. */
function ImageSlot({ label, value, target, shape, hint, card, previewW = 90, outputType = 'image/webp', onChange, storageKey, findName, canRemove }) {
  const { AdminIcon, Btn, Field, fileToDataURL, uploadToStorage, storageReady } = window.ADMIN_UI;
  const [raw, setRaw] = useState(null);     // what is open in the crop window
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const [finding, setFinding] = useState(false);
  const inputRef = useRef(null);
  // An upload takes a while. It must not bring back what the project was when it started.
  const latest = useRef(onChange);
  latest.current = onChange;

  const shapes = Array.isArray(target) ? target : [{ id: 'fixed', ...target }];

  const handleFiles = async (files) => {
    const f = files && files[0];
    if (!f || !f.type.startsWith('image/')) return;
    setErr(null);
    setRaw(await fileToDataURL(f));
  };

  const onCropped = async (dataUrl) => {
    setRaw(null); setErr(null);
    // Only encoded image bytes may go to Storage; its rules refuse anything else as
    // storage/unauthorized, which reads like a login problem.
    if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) {
      setErr('The editor gave no image, so nothing was uploaded.');
      return;
    }
    // The type the canvas produced, not the one asked for: it can fall back to another.
    const actualType = (dataUrl.match(/^data:([^;,]+)/) || [, outputType])[1];
    const ext = actualType === 'image/png' ? 'png' : actualType === 'image/webp' ? 'webp' : 'jpg';
    const key = (storageKey || (label || 'image').toLowerCase().replace(/[^a-z0-9]+/g, '-')) + '-' + Date.now() + '.' + ext;
    if (!storageReady()) {
      setErr('Sign in to upload images to Storage.');
      return;
    }
    setBusy(true);
    try {
      const url = await uploadToStorage('images/' + key, dataUrl);
      latest.current(url);
    } catch (e) { setErr((e && e.message) || 'upload failed'); }
    finally { setBusy(false); }
  };

  const drop = {
    onDragOver: (e) => { e.preventDefault(); setOver(true); },
    onDragLeave: () => setOver(false),
    onDrop: (e) => { e.preventDefault(); setOver(false); handleFiles(e.dataTransfer.files); },
  };
  const status = busy ? 'Uploading…' : (err ? '⚠ ' + err : (hint || 'Drop an image or browse'));
  const actions = (
    <>
      <Btn sm icon="upload" onClick={() => inputRef.current.click()} disabled={busy} title={value ? 'Replace' : 'Upload'}><span className="btn__label">{value ? 'Replace' : 'Upload'}</span></Btn>
      {value && <Btn sm icon="crop" onClick={() => { setErr(null); setRaw(value); }} disabled={busy} title="Edit image"><span className="btn__label">Edit image</span></Btn>}
      {value && canRemove && <Btn sm icon="trash" onClick={() => { setErr(null); onChange(''); }} disabled={busy} title="Remove"><span className="btn__label">Remove</span></Btn>}
    </>
  );
  const rest = (
    <>
      <input ref={inputRef} type="file" accept="image/*" hidden onChange={(e) => { handleFiles(e.target.files); e.target.value = ''; }} />
      {raw && (
        // On the page itself: inside a row its buttons would take the small size of the row's buttons.
        ReactDOM.createPortal(<CropModal src={raw.startsWith('data:') ? raw : window.assetUrl(raw)} shapes={shapes} shape={shape} outputType={outputType} title={label} isFolder={card === 'folder'}
          onCancel={() => setRaw(null)} onSave={onCropped} />, document.body)
      )}
    </>
  );

  if (card === 'row') {
    return (
      <div className={'imgrow' + (over ? ' over' : '')} role="group" aria-label={label} {...drop}>
        {value ? <img src={window.assetUrl(value)} alt={`Current ${label.toLowerCase()}`} /> : <span className="imgrow__none"><AdminIcon name="image" size={16} /></span>}
        {actions}
        {(busy || err) && <span className="helptext" data-tone={err ? 'error' : undefined} role={err ? 'alert' : 'status'}>{busy ? 'Uploading…' : err}</span>}
        {rest}
      </div>
    );
  }

  if (card) {
    const picture = value
      ? <img src={window.assetUrl(value)} alt={`Current ${label.toLowerCase()}`} />
      : <span className="imgcard__none"><AdminIcon name="image" size={24} /></span>;
    return (
      <div className={'imgcard' + (over ? ' over' : '')} data-card={card} role="group" aria-label={label} {...drop}>
        <div className="imgcard__view" data-busy={busy}>
          {card === 'folder' && value ? <div className="folderview"><window.FolderPicture className="folderview__pic" src={window.assetUrl(value)} alt="Current thumbnail" /></div> : picture}
        </div>
        <div className="imgcard__bd">
          <div className="imgcard__text">
            <b>{label}</b>
            <span className="helptext" data-tone={err ? 'error' : undefined} role={err ? 'alert' : 'status'}>{status}</span>
          </div>
          <div className="imgcard__act">
            {findName !== undefined && <Btn sm kind="primary" icon="search" onClick={() => setFinding(!finding)} disabled={busy}>Find logo</Btn>}
            {actions}
          </div>
        </div>
        {finding && <LogoFinder key={findName} name={findName} onClose={() => setFinding(false)} onPick={(url) => { setFinding(false); setErr(null); latest.current(url); }} />}
        {rest}
      </div>
    );
  }

  const [{ w, h }] = shapes;
  const size = { width: previewW, height: Math.round(previewW * (h / w)) };
  return (
    <Field label={label} hint={`${w}×${h}`}>
      <div className={'drop' + (over ? ' over' : '')} {...drop}>
        {value
          ? <img className="drop__preview" src={window.assetUrl(value)} alt="" style={size} />
          : <div className="drop__preview" style={{ ...size, display: 'grid', placeItems: 'center', color: 'var(--fg-mute)' }}><AdminIcon name="image" size={22} /></div>}
        <div className="drop__info">
          <div className="nm">{label}</div>
          <div className="dim">{status}</div>
          <div className="act">{actions}</div>
        </div>
      </div>
      {rest}
    </Field>
  );
}

window.ADMIN_CROP = { CropModal, ImageSlot };
