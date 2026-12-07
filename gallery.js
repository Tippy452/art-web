'use strict';

(() => {
  const repo = 'Tippy452/art-web';
  const api = 'https://api.github.com';
  const categories = {
    characters: 'Characters',
    horror: 'Horror',
    animals: 'Animals',
    tattoos: 'Tattoo art',
    seasonal: 'Seasonal',
    sketchbook: 'Sketchbook',
    uploads: 'Your uploads'
  };
  const grid = document.getElementById('gallery-grid');
  const filters = document.querySelectorAll('.filter[data-filter]');
  const previewDialog = document.getElementById('preview-dialog');
  const ownerDialog = document.getElementById('owner-dialog');
  const loginForm = document.getElementById('login-form');
  const artForm = document.getElementById('art-form');
  const tokenInput = document.getElementById('owner-token');
  const select = document.getElementById('art-select');
  const titleInput = document.getElementById('art-title');
  const altInput = document.getElementById('art-alt');
  const categoryInput = document.getElementById('art-category');
  const fileInput = document.getElementById('art-file');
  const ownerStatus = document.getElementById('owner-status');
  let activeFilter = 'all';
  let token = '';
  let ownerArt = [];
  let gallerySha = '';

  function applyFilter(filter) {
    activeFilter = filter;
    document.body.dataset.theme = filter;
    filters.forEach(button => button.setAttribute('aria-pressed', String(button.dataset.filter === filter)));
    grid.querySelectorAll('.art-card').forEach(card => {
      card.hidden = filter !== 'all' && card.dataset.category !== filter;
    });
  }

  function renderGallery(items) {
    const cards = items.map(item => {
      const card = document.createElement('article');
      card.className = 'art-card';
      if (window.matchMedia('(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)').matches) {
        card.addEventListener('pointermove', event => {
          const bounds = card.getBoundingClientRect();
          const horizontal = (event.clientX - bounds.left) / bounds.width - 0.5;
          const vertical = (event.clientY - bounds.top) / bounds.height - 0.5;
          card.style.setProperty('--tilt-x', `${-vertical * 12}deg`);
          card.style.setProperty('--tilt-y', `${horizontal * 12}deg`); card.style.setProperty('--pointer-x', `${((event.clientX - bounds.left) / bounds.width) * 100}%`); card.style.setProperty('--pointer-y', `${((event.clientY - bounds.top) / bounds.height) * 100}%`);
        });
        card.addEventListener('pointerleave', () => {
          card.style.removeProperty('--tilt-x');
          card.style.removeProperty('--tilt-y'); card.style.removeProperty('--pointer-x'); card.style.removeProperty('--pointer-y');
        });
      }
      card.dataset.category = item.category;
      const button = document.createElement('button');
      button.className = 'art-preview';
      button.type = 'button';
      button.setAttribute('aria-label', `Preview ${item.title}`);
      const image = document.createElement('img');
      image.src = item.thumbnail;
      image.dataset.original = item.image;
      image.alt = item.alt;
      image.loading = 'lazy';
      image.decoding = 'async';
      button.append(image);
      const copy = document.createElement('div');
      copy.className = 'card-copy';
      const heading = document.createElement('h3');
      heading.textContent = item.title;
      const category = document.createElement('p');
      category.textContent = categories[item.category] || item.category;
      copy.append(heading, category);
      card.append(button, copy);
      return card;
    });
    grid.replaceChildren(...cards);
    applyFilter(activeFilter);
  }

  async function loadGallery() {
    const response = await fetch('gallery.json', { cache: 'no-cache' });
    if (!response.ok) throw new Error(`Gallery data could not be loaded (HTTP ${response.status}).`);
    const items = await response.json();
    if (!Array.isArray(items)) throw new Error('Gallery data has an invalid format.');
    renderGallery(items);
  }

  filters.forEach(button => button.addEventListener('click', () => applyFilter(button.dataset.filter)));
  grid.addEventListener('click', event => {
    const button = event.target.closest('.art-preview');
    if (!button) return;
    const original = button.querySelector('img');
    const image = document.createElement('img');
    image.src = original.dataset.original || original.src;
    image.alt = original.alt;
    previewDialog.querySelector('.dialog-art').replaceChildren(image);
    previewDialog.querySelector('#preview-title').textContent = button.closest('.art-card').querySelector('h3').textContent;
    previewDialog.showModal();
  });
  previewDialog.querySelector('.dialog-close').addEventListener('click', () => previewDialog.close());

  document.getElementById('contact').addEventListener('click', event => {
    event.preventDefault();
    const contactEmail = '';
    const notice = document.getElementById('inquiry-notice');
    if (!contactEmail) {
      notice.textContent = 'Add your email address to the contactEmail setting in the page script to enable inquiries.';
      notice.hidden = false;
      return;
    }
    const subject = encodeURIComponent('Illustration inquiry');
    const body = encodeURIComponent('Hello Ṣ̌aŧuřn,\n\nI would like to ask about an illustration.\n\n');
    window.location.href = `mailto:${contactEmail}?subject=${subject}&body=${body}`;
  });

  function openOwnerEditor() {
    ownerStatus.textContent = '';
    if (!ownerDialog.open) ownerDialog.showModal();
  }

  document.getElementById('owner-button').addEventListener('click', openOwnerEditor);
  document.getElementById('owner-close').addEventListener('click', () => ownerDialog.close());

  async function github(path, options = {}) {
    const response = await fetch(`${api}${path}`, {
      ...options,
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'X-GitHub-Api-Version': '2022-11-28',
        ...(options.body ? { 'Content-Type': 'application/json' } : {})
      }
    });
    const data = await response.json();
    if (!response.ok) {
      if (response.status === 409) throw new Error('The gallery changed elsewhere. Sign out and sign in again before retrying.');
      throw new Error(`GitHub request failed (${response.status}): ${data.message || 'Unknown error'}`);
    }
    return data;
  }

  function decodeText(base64) {
    const binary = atob(base64.replace(/\s/g, ''));
    return new TextDecoder().decode(Uint8Array.from(binary, character => character.charCodeAt(0)));
  }

  function encodeText(text) {
    const bytes = new TextEncoder().encode(text);
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary);
  }

  function populateSelect() {
    select.replaceChildren(new Option('Add new artwork', 'new'));
    ownerArt.forEach((item, index) => select.add(new Option(item.title, String(index))));
    select.value = 'new';
    populateEditor();
  }

  function populateEditor() {
    const item = select.value === 'new' ? null : ownerArt[Number(select.value)];
    titleInput.value = item ? item.title : '';
    altInput.value = item ? item.alt : '';
    categoryInput.value = item ? item.category : 'uploads';
    fileInput.value = '';
    fileInput.required = !item; document.getElementById('save-art').textContent = item ? 'Save changes' : 'Add artwork';
  }

  select.addEventListener('change', populateEditor);
  loginForm.addEventListener('submit', async event => {
    event.preventDefault();
    const button = loginForm.querySelector('button');
    button.disabled = true;
    ownerStatus.textContent = 'Checking GitHub access…';
    token = tokenInput.value.trim();
    tokenInput.value = '';
    try {
      await github('/user');
      const repository = await github(`/repos/${repo}`);
      if (!repository.permissions || !repository.permissions.push) throw new Error('This GitHub account does not have permission to edit the gallery repository.');
      const data = await github(`/repos/${repo}/contents/gallery.json?ref=main`);
      const items = JSON.parse(decodeText(data.content));
      if (!Array.isArray(items) || !data.sha) throw new Error('GitHub returned invalid gallery data.');
      ownerArt = items;
      gallerySha = data.sha;
      populateSelect();
      document.getElementById('owner-login').hidden = true;
      document.getElementById('owner-editor').hidden = false;
      ownerStatus.textContent = 'Signed in. Select artwork to edit, or add a new image.';
    } catch (error) {
      token = '';
      ownerStatus.textContent = `Sign-in failed: ${error.message}`;
    } finally {
      button.disabled = false;
    }
  });

  document.getElementById('owner-signout').addEventListener('click', () => {
    token = '';
    ownerArt = [];
    gallerySha = '';
    artForm.reset();
    document.getElementById('owner-login').hidden = false;
    document.getElementById('owner-editor').hidden = true;
    ownerStatus.textContent = 'Signed out.';
  });

  function fileToBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('Could not read the selected image.'));
      reader.onload = () => resolve(reader.result.split(',')[1]);
      reader.readAsDataURL(file);
    });
  }

  async function makeThumbnail(file) {
    const url = URL.createObjectURL(file);
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      const scale = Math.min(1, 800 / Math.max(image.naturalWidth, image.naturalHeight));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
      const context = canvas.getContext('2d');
      if (!context) throw new Error('Could not create an image preview.');
      context.fillStyle = '#faf7f9';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.82));
      if (!blob) throw new Error('Could not generate an image preview.');
      return blob;
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  async function putFile(path, content, message, sha) {
    const body = { message, content, branch: 'main' };
    if (sha) body.sha = sha;
    return github(`/repos/${repo}/contents/${path.split('/').map(encodeURIComponent).join('/')}`, {
      method: 'PUT',
      body: JSON.stringify(body)
    });
  }

  artForm.addEventListener('submit', async event => {
    event.preventDefault();
    const file = fileInput.files[0];
    const index = select.value === 'new' ? -1 : Number(select.value);
    let uploadedFiles = false;
    const controls = artForm.querySelectorAll('input, select, button');
    controls.forEach(control => { control.disabled = true; });
    ownerStatus.textContent = 'Saving artwork to GitHub…';
    try {
      if (file && !['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) throw new Error('Choose a JPEG, PNG, or WebP image.');
      if (file && file.size > 20 * 1024 * 1024) throw new Error('The image must be 20 MB or smaller.');
      if (index < 0 && !file) throw new Error('Choose an image for the new artwork.');
      const item = index < 0 ? {} : { ...ownerArt[index] };
      item.title = titleInput.value.trim();
      item.alt = altInput.value.trim();
      item.category = categoryInput.value;
      if (!item.title || !item.alt || !categories[item.category]) throw new Error('Enter a title, description, and category.');
      if (file) {
        const extension = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }[file.type];
        const id = crypto.randomUUID();
        const imagePath = `art/${id}.${extension}`;
        const thumbnailPath = `thumbnails/${id}.jpg`;
        const thumbnail = await makeThumbnail(file);
        await putFile(imagePath, await fileToBase64(file), 'Add gallery image');
        uploadedFiles = true;
        await putFile(thumbnailPath, await fileToBase64(thumbnail), 'Add gallery preview');
        item.image = imagePath;
        item.thumbnail = thumbnailPath;
      }
      const updated = ownerArt.slice();
      if (index < 0) updated.unshift(item);
      else updated[index] = item;
      const result = await putFile('gallery.json', encodeText(`${JSON.stringify(updated, null, 2)}\n`), 'Update gallery artwork', gallerySha);
      ownerArt = updated;
      gallerySha = result.content.sha;
      populateSelect();
      ownerStatus.textContent = 'Saved to GitHub. The public gallery will update after GitHub Pages finishes rebuilding.';
    } catch (error) {
      ownerStatus.textContent = `Could not save artwork: ${error.message}${uploadedFiles ? ' Image files were uploaded but the gallery may not have been updated; retrying may leave unused files in the repository.' : ''}`;
    } finally {
      controls.forEach(control => { control.disabled = false; });
    }
  });

  loadGallery().catch(error => {
    document.getElementById('gallery-status').textContent = `${error.message} Showing the original gallery instead.`;
  });
})();
