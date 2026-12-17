/* tworca.hussmc.pl — drobne interakcje: kopiowanie, potwierdzenia, kod łączenia, czat */
(() => {
  'use strict';

  // ---------- kopiowanie komend ----------
  document.addEventListener('click', async (e) => {
    const el = e.target.closest('[data-copy]');
    if (!el) return;
    const text = el.getAttribute('data-copy');
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = Object.assign(document.createElement('textarea'), { value: text });
      document.body.append(ta); ta.select(); document.execCommand('copy'); ta.remove();
    }
    const old = el.textContent;
    el.textContent = 'Skopiowano! ✅';
    setTimeout(() => { el.textContent = old; }, 1400);
  });

  // ---------- potwierdzenia przy ważnych akcjach ----------
  document.addEventListener('click', (e) => {
    const el = e.target.closest('[data-confirm]');
    if (el && !window.confirm(el.getAttribute('data-confirm'))) e.preventDefault();
  });

  // ---------- animacja wejścia ----------
  const reveal = document.querySelectorAll('.reveal');
  if ('IntersectionObserver' in window && reveal.length) {
    const io = new IntersectionObserver((entries) => {
      entries.forEach((en) => { if (en.isIntersecting) { en.target.classList.add('is-in'); io.unobserve(en.target); } });
    }, { threshold: 0.12 });
    reveal.forEach((el) => io.observe(el));
  } else {
    reveal.forEach((el) => el.classList.add('is-in'));
  }

  // ---------- kod do połączenia konta Minecraft ----------
  const genBtn = document.querySelector('[data-generate-code]');
  const codeBox = document.getElementById('link-code');
  let polling = null;
  const startPolling = () => {
    if (polling) return;
    polling = setInterval(async () => {
      try {
        const res = await fetch('/api/stan-polaczenia', { headers: { Accept: 'application/json' } });
        const data = await res.json();
        if (data.linked) { clearInterval(polling); location.hash = 'platforma'; location.reload(); }
      } catch { /* spróbujemy za chwilę */ }
    }, 4000);
  };
  if (genBtn) {
    if (codeBox && !codeBox.classList.contains('hidden')) startPolling();
    genBtn.addEventListener('click', async () => {
      genBtn.disabled = true;
      try {
        const res = await fetch('/panel/kod', { method: 'POST', headers: { Accept: 'application/json' } });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Błąd');
        codeBox.querySelector('[data-code]').textContent = data.code;
        codeBox.classList.remove('hidden');
        genBtn.textContent = '🔑 Nowy kod';
        startPolling();
      } catch (err) {
        alert(err.message);
      } finally {
        genBtn.disabled = false;
      }
    });
  }

  // ---------- wybór waluty: pełnoletność tylko dla zł ----------
  const curForm = document.getElementById('currency-form');
  if (curForm) {
    const adult = document.getElementById('adult-check');
    curForm.addEventListener('change', () => {
      const zl = curForm.querySelector('input[name="currency"]:checked')?.value === 'zl';
      adult.classList.toggle('hidden', !zl);
      adult.querySelector('input').required = zl;
    });
  }

  // ---------- czat ----------
  const chat = document.getElementById('chat');
  if (!chat) return;
  const list = document.getElementById('chat-list');
  const form = document.getElementById('chat-form');
  const ticketId = chat.dataset.ticket;
  const me = chat.dataset.me;
  let last = chat.dataset.last || '';
  const seen = new Set([...list.querySelectorAll('.msg')].map((m) => m.dataset.id));
  const scrollDown = () => { list.scrollTop = list.scrollHeight; };
  scrollDown();

  const fmt = (iso) => new Date(iso).toLocaleString('pl-PL', { dateStyle: 'short', timeStyle: 'short' });
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };

  function render(m, mine) {
    if (seen.has(m.id)) return;
    seen.add(m.id);
    const wrap = el('div', 'msg' + (m.system ? ' msg--system' : mine ? ' msg--mine' : m.staff ? ' msg--staff' : ''));
    wrap.dataset.id = m.id;
    if (!m.system) {
      const img = el('img', 'avatar avatar--sm');
      img.src = m.avatar || 'https://cdn.discordapp.com/embed/avatars/0.png';
      img.alt = ''; img.width = 30; img.height = 30;
      wrap.append(img);
    }
    const body = el('div', 'msg__body');
    if (!m.system) {
      const meta = el('div', 'msg__meta', m.author);
      if (m.staff) meta.append(' ', el('span', 'tag tag--yellow', 'Administracja'));
      meta.append(' ', el('span', 'src' + (m.source === 'discord' ? ' src--discord' : ''), m.source === 'discord' ? 'Discord' : 'strona'));
      meta.append(' ', el('span', '', fmt(m.at)));
      body.append(meta);
    }
    body.append(el('div', 'msg__text', m.content));
    wrap.append(body);
    list.append(wrap);
  }

  async function poll() {
    try {
      const res = await fetch(`/api/rozmowa/${ticketId}/wiadomosci?after=${encodeURIComponent(last)}`, { headers: { Accept: 'application/json' } });
      if (!res.ok) return;
      const data = await res.json();
      const nearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 120;
      data.messages.forEach((m) => { render(m, !m.system && m.authorId === me); last = m.at; });
      if (data.messages.length && nearBottom) scrollDown();
      if (data.status === 'closed' && form) location.reload();
    } catch { /* ignoruj */ }
  }
  setInterval(poll, 3000);

  if (form) {
    const ta = form.querySelector('textarea');
    ta.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); form.requestSubmit(); }
    });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const content = ta.value.trim();
      if (!content) return;
      const btn = form.querySelector('button');
      btn.disabled = true;
      try {
        const res = await fetch(`/api/rozmowa/${ticketId}/wiadomosci`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ content }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Nie udało się wysłać.');
        render(data.message, true);
        last = data.message.at > last ? data.message.at : last;
        ta.value = '';
        scrollDown();
      } catch (err) {
        alert(err.message);
      } finally {
        btn.disabled = false;
        ta.focus();
      }
    });
  }
})();
