'use strict';

(() => {
  const apiOrigin = 'https://art-gallery-owner.tippy1d17.workers.dev';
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
  const usernameInput = document.getElementById('owner-username');
  const passwordInput = document.getElementById('owner-password');
  const select = document.getElementById('art-select');
  const titleInput = document.getElementById('art-title');
  const altInput = document.getElementById('art-alt');
  const categoryInput = document.getElementById('art-category');
  const fileInput = document.getElementById('art-file');
  const ownerStatus = document.getElementById('owner-status');
  let activeFilter = 'all';
  let sessionToken = '';
  let ownerArt = [];
  let galleryRevision = '';

  const particles = document.querySelectorAll('.theme-particle');
  document.addEventListener('click', event => {
    if (event.detail === 0 || document.querySelector('dialog[open]') ||
        event.target.closest('button, a, input, select, textarea, .art-card')) return;
    for (const particle of particles) {
      if (particle.classList.contains('is-popping')) continue;
      const bounds = particle.getBoundingClientRect();
      const padding = event.pointerType === 'touch' ? 8 : 0;
      if (event.clientX >= bounds.left - padding && event.clientX <= bounds.right + padding &&
          event.clientY >= bounds.top - padding && event.clientY <= bounds.bottom + padding) {
        particle.classList.add('is-popping');
        setTimeout(() => particle.classList.remove('is-popping'), 900);
        break;
      }
    }
  });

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
    const response = await fetch(`${apiOrigin}/api/gallery`, { cache: 'no-cache' });
    if (!response.ok) throw new Error(`Gallery data could not be loaded (HTTP ${response.status}).`);
    const { items } = await response.json();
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

  function clearSession() {
    ownerArt = [];
    sessionToken = '';
    galleryRevision = '';
    document.getElementById('owner-login').hidden = false;
    document.getElementById('owner-editor').hidden = true;
  }

  async function serverRequest(path, body) {
    const response = await fetch(`${apiOrigin}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(sessionToken ? { Authorization: `Bearer ${sessionToken}` } : {}) },
      body: JSON.stringify(body)
    });
    const data = await response.json();
    if (!response.ok) {
      if (response.status === 409) throw new Error('The gallery changed elsewhere. Sign out and sign in again before retrying.');
      if (response.status === 401 && sessionToken && path !== '/api/login') {
        clearSession();
        throw new Error('Your session expired. Sign in again before retrying.');
      }
      throw new Error(data.message || `Server request failed (HTTP ${response.status}).`);
    }
    return data;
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
    ownerStatus.textContent = 'Signing in…';
    try {
      const data = await serverRequest('/api/login', { username: usernameInput.value, password: passwordInput.value });
      if (typeof data.token !== 'string' || !Array.isArray(data.items) || typeof data.revision !== 'string') {
        throw new Error('The server returned an invalid sign-in response.');
      }
      sessionToken = data.token;
      ownerArt = data.items;
      galleryRevision = data.revision;
      populateSelect();
      document.getElementById('owner-login').hidden = true;
      document.getElementById('owner-editor').hidden = false;
      ownerStatus.textContent = 'Signed in. Select artwork to edit, or add a new image.';
    } catch (error) {
      ownerStatus.textContent = `Sign-in failed: ${error.message}`;
    } finally {
      passwordInput.value = '';
      button.disabled = false;
    }
  });

  document.getElementById('owner-signout').addEventListener('click', async () => {
    try {
      await serverRequest('/api/logout', {});
    } catch (error) {
      ownerStatus.textContent = `Sign-out failed: ${error.message}`;
      return;
    }
    clearSession();
    artForm.reset();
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

  artForm.addEventListener('submit', async event => {
    event.preventDefault();
    const file = fileInput.files[0];
    const index = select.value === 'new' ? -1 : Number(select.value);
    const controls = artForm.querySelectorAll('input, select, button');
    controls.forEach(control => { control.disabled = true; });
    ownerStatus.textContent = 'Saving artwork…';
    try {
      if (file && !['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) throw new Error('Choose a JPEG, PNG, or WebP image.');
      if (file && file.size > 20 * 1024 * 1024) throw new Error('The image must be 20 MB or smaller.');
      if (index < 0 && !file) throw new Error('Choose an image for the new artwork.');
      const item = { title: titleInput.value.trim(), alt: altInput.value.trim(), category: categoryInput.value };
      if (!item.title || !item.alt || !categories[item.category]) throw new Error('Enter a title, description, and category.');
      let image = null;
      if (file) {
        const thumbnail = await makeThumbnail(file);
        image = { type: file.type, content: await fileToBase64(file), thumbnail: await fileToBase64(thumbnail) };
      }
      const result = await serverRequest('/api/artwork', { index, item, image, revision: galleryRevision });
      ownerArt = result.items;
      galleryRevision = result.revision;
      renderGallery(ownerArt);
      populateSelect();
      ownerStatus.textContent = 'Artwork saved.';
    } catch (error) {
      ownerStatus.textContent = `Could not save artwork: ${error.message}`;
    } finally {
      controls.forEach(control => { control.disabled = false; });
    }
  });

  loadGallery().catch(error => {
    document.getElementById('gallery-status').textContent = `${error.message} Showing the original gallery instead.`;
  });
})();
