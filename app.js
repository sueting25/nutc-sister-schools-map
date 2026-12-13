import { NTCUST_HOME, REGIONS, SISTER_SCHOOLS } from './schools-data.js';
import { UI_TEXT } from './i18n.js';
import { buildGoogleMapsLink, buildSatelliteEmbedUrl, resolveCampusPhoto } from './campus-media.js';

const L = window.L;
const regionMap = new Map(REGIONS.map((r) => [r.id, r]));
const schoolMap = new Map(SISTER_SCHOOLS.map((s) => [s.id, s]));

// Derive hosting level ('oia' | 'college') from raw official typeZh string
function getUnitKey(school) {
  return school.typeZh && school.typeZh.includes('國際事務處') ? 'oia' : 'college';
}

// ISO-like short country code for compact sky-blue circular badges & card fallbacks
const COUNTRY_CODES = {
  'Mainland China': 'CN',
  Macau: 'MO',
  Japan: 'JP',
  'South Korea': 'KR',
  Vietnam: 'VN',
  Indonesia: 'ID',
  Philippines: 'PH',
  Thailand: 'TH',
  Malaysia: 'MY',
  USA: 'US',
  Canada: 'CA',
  Switzerland: 'CH',
  'United Kingdom': 'UK',
  Germany: 'DE',
  Australia: 'AU',
  'New Zealand': 'NZ'
};

// Build Country facet list sorted by count desc
const countryStats = (() => {
  const counts = new Map();
  SISTER_SCHOOLS.forEach((s) => {
    const existing = counts.get(s.countryEn);
    if (existing) {
      existing.count += 1;
    } else {
      counts.set(s.countryEn, {
        key: s.countryEn,
        nameEn: s.countryEn,
        nameZh: s.countryZh,
        code: COUNTRY_CODES[s.countryEn] || s.countryEn.slice(0, 2).toUpperCase(),
        count: 1
      });
    }
  });
  return Array.from(counts.values()).sort((a, b) => b.count - a.count);
})();

// Precompute deterministic anti-overlap offsets so all 140 individual teardrop pins remain clickable
const pinCoords = (() => {
  const result = new Map();
  const groups = [];
  SISTER_SCHOOLS.forEach((s) => {
    let targetGroup = groups.find(
      (g) => Math.abs(g.lat - s.lat) < 0.005 && Math.abs(g.lng - s.lng) < 0.005
    );
    if (!targetGroup) {
      targetGroup = { lat: s.lat, lng: s.lng, items: [] };
      groups.push(targetGroup);
    }
    targetGroup.items.push(s);
  });

  groups.forEach((g) => {
    if (g.items.length === 1) {
      const s = g.items[0];
      result.set(s.id, [s.lat, s.lng]);
      return;
    }
    g.items.forEach((s, idx) => {
      const ring = Math.floor(idx / 8);
      const radius = 0.035 + 0.015 * ring;
      const angle = ((idx % 8) / Math.min(8, g.items.length - ring * 8)) * Math.PI * 2;
      result.set(s.id, [
        s.lat + Math.sin(angle) * radius * 0.72,
        s.lng + Math.cos(angle) * radius
      ]);
    });
  });
  return result;
})();

// State
const initialParams = new URLSearchParams(window.location.search);
let currentLang = initialParams.get('lang') === 'en' ? 'en' : 'zh';
let currentView = 'home'; // 'home' | 'list' | 'detail'
let currentBasemap = 'standard';
let selectedRegions = new Set();
let selectedUnits = new Set();
let selectedCountries = new Set();
let searchQuery = '';
let selectedSchoolId = null;
let showRoutes = false;
let currentMediaTab = 'photo';
let currentPhotoReqId = 0;
let currentPhotoUrl = '';
let currentNarration = '';
let isSpeaking = false;
let isHeroCollapsed = false;

function t() {
  return UI_TEXT[currentLang] || UI_TEXT.zh;
}

function haversineKm(lat1, lng1, lat2, lng2) {
  const R = 6371;
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return Math.round(R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
}

function syncUrlState() {
  const url = new URL(window.location.href);
  if (currentLang === 'en') url.searchParams.set('lang', 'en');
  else url.searchParams.delete('lang');

  if (selectedSchoolId) url.searchParams.set('school', selectedSchoolId);
  else url.searchParams.delete('school');

  window.history.replaceState({}, '', url);
}

// SVG Icon Generators matching Mapme aesthetic
function makeTeardropSvg(color, size = 20) {
  const w = size;
  const h = Math.round((size * 30) / 24);
  return `<svg width="${w}" height="${h}" viewBox="0 0 24 30" aria-hidden="true">
    <path d="M12 1C5.9 1 1 5.9 1 12c0 8.2 11 17 11 17s11-8.8 11-17c0-6.1-4.9-11-11-11z" fill="${color}" stroke="#ffffff" stroke-width="1.8"/>
    <circle cx="12" cy="11.2" r="3.8" fill="#ffffff"/>
  </svg>`;
}

function makeUnitBadgeSvg(unitKey) {
  const glyph =
    unitKey === 'oia'
      ? `<path d="M12 3L4 8h16L12 3zm-6 7v7h2.5v-7H6zm4.75 0v7h2.5v-7h-2.5zM15.5 10v7H18v-7h-2.5zM3 19h18v2H3v-2z" fill="#111827"/>`
      : `<path d="M12 4L2 9l10 5 8-4v6h2V9L12 4zm-6 7.8v4.5c0 1.8 2.7 3.2 6 3.2s6-1.4 6-3.2v-4.5l-6 3-6-3z" fill="#111827"/>`;
  return `<span class="sky-circle-badge"><svg width="13" height="13" viewBox="0 0 24 24" aria-hidden="true">${glyph}</svg></span>`;
}

// ==========================================================================
// Initialize Leaflet 2D Map
// ==========================================================================
const WORLD_CENTER = [22, 42];
const WORLD_ZOOM = 2;

const map = L.map('map', {
  zoomControl: false,
  worldCopyJump: true,
  minZoom: 2,
  maxZoom: 18,
  maxBoundsViscosity: 0.6
}).setView(WORLD_CENTER, WORLD_ZOOM);

const basemaps = {
  standard: L.tileLayer(
    'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}',
    {
      attribution: 'Tiles &copy; Esri',
      maxZoom: 18
    }
  ),
  satellite: L.layerGroup([
    L.tileLayer(
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      {
        attribution: 'Tiles &copy; Esri',
        maxZoom: 18
      }
    ),
    L.tileLayer(
      'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}',
      {
        maxZoom: 18
      }
    )
  ]),
  dark: L.layerGroup([
    L.tileLayer(
      'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}',
      {
        attribution: 'Tiles &copy; Esri',
        maxZoom: 16
      }
    ),
    L.tileLayer(
      'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}',
      {
        maxZoom: 16
      }
    )
  ])
};

basemaps.standard.addTo(map);
window.addEventListener('resize', () => map.invalidateSize());

// NTCUST Taichung Home Pin
const homeIcon = L.divIcon({
  className: 'mapme-pin-wrapper',
  html: `<div class="home-pin-badge">★ <span id="home-pin-text">${t().homeTooltip}</span></div>`,
  iconSize: [190, 28],
  iconAnchor: [95, 14]
});

const homeMarker = L.marker([NTCUST_HOME.lat, NTCUST_HOME.lng], {
  icon: homeIcon,
  zIndexOffset: 1000
}).addTo(map);

homeMarker.on('click', () => {
  map.flyTo([NTCUST_HOME.lat, NTCUST_HOME.lng], 7, { duration: 0.85 });
});

// Flight Arcs Layer
const routesLayer = L.layerGroup().addTo(map);

function makeCurvedArcPoints(lat1, lng1, lat2, lng2, steps = 40) {
  let dLng = lng2 - lng1;
  if (dLng > 180) dLng -= 360;
  if (dLng < -180) dLng += 360;
  const endLng = lng1 + dLng;

  const midLat = (lat1 + lat2) / 2 + Math.min(20, Math.hypot(lat2 - lat1, dLng) * 0.22);
  const midLng = (lng1 + endLng) / 2;

  const pts = [];
  for (let i = 0; i <= steps; i++) {
    const u = i / steps;
    const lat = (1 - u) * (1 - u) * lat1 + 2 * (1 - u) * u * midLat + u * u * lat2;
    const lng = (1 - u) * (1 - u) * lng1 + 2 * (1 - u) * u * midLng + u * u * endLng;
    pts.push([lat, lng]);
  }
  return pts;
}

function renderFlightRoutes() {
  routesLayer.clearLayers();
  if (!showRoutes) return;

  REGIONS.forEach((reg) => {
    const pts = makeCurvedArcPoints(NTCUST_HOME.lat, NTCUST_HOME.lng, reg.lat, reg.lng, 36);
    L.polyline(pts, {
      color: reg.color,
      weight: 1.8,
      opacity: selectedSchoolId ? 0.25 : 0.65,
      dashArray: '6 8',
      className: 'flight-arc-path',
      interactive: false
    }).addTo(routesLayer);
  });

  if (selectedSchoolId) {
    const school = schoolMap.get(selectedSchoolId);
    if (school) {
      const pts = makeCurvedArcPoints(NTCUST_HOME.lat, NTCUST_HOME.lng, school.lat, school.lng, 48);
      L.polyline(pts, {
        color: '#ea4335',
        weight: 3.2,
        opacity: 0.92,
        dashArray: '8 8',
        className: 'flight-arc-path',
        interactive: false
      }).addTo(routesLayer);
    }
  }
}

// Individual Mapme Teardrop Markers Layer (No Cluster Bubbles)
const markersLayer = L.layerGroup().addTo(map);
const markerMap = new Map();

function createPinIcon(color, isActive) {
  return L.divIcon({
    className: 'mapme-pin-wrapper',
    html: `<div class="mapme-pin-wrap${isActive ? ' is-active' : ''}">
      ${isActive ? '<span class="pin-pulse-ring" aria-hidden="true"></span>' : ''}
      <svg class="mapme-pin" viewBox="0 0 24 30" aria-hidden="true">
        <path d="M12 1C5.9 1 1 5.9 1 12c0 8.2 11 17 11 17s11-8.8 11-17c0-6.1-4.9-11-11-11z" fill="${color}" stroke="#ffffff" stroke-width="2"/>
        <circle cx="12" cy="11.2" r="3.8" fill="#ffffff"/>
      </svg>
    </div>`,
    iconSize: [24, 32],
    iconAnchor: [12, 32],
    tooltipAnchor: [0, -30]
  });
}

SISTER_SCHOOLS.forEach((school) => {
  const reg = regionMap.get(school.region);
  const color = reg?.color || '#1d74d2';
  const coords = pinCoords.get(school.id) || [school.lat, school.lng];

  const marker = L.marker(coords, {
    icon: createPinIcon(color, false)
  });

  marker.bindTooltip(`${school.nameZh} · ${school.countryZh}`, {
    direction: 'top',
    className: 'mapme-tooltip',
    opacity: 0.98
  });

  marker.on('tooltipopen', (e) => {
    const tipEl = e.tooltip?.getElement();
    if (tipEl) {
      const tipColor = school.id === selectedSchoolId ? '#ea4335' : color;
      tipEl.style.setProperty('--tip-bg', tipColor);
    }
  });

  marker.on('click', () => selectSchool(school.id));
  markerMap.set(school.id, { marker, color, school, coords });
});

function refreshMarkers(filtered) {
  markersLayer.clearLayers();
  filtered.forEach((school) => {
    const entry = markerMap.get(school.id);
    if (!entry) return;
    const isSel = school.id === selectedSchoolId;
    entry.marker.setIcon(createPinIcon(isSel ? '#ea4335' : entry.color, isSel));
    entry.marker.setZIndexOffset(isSel ? 950 : 0);
    markersLayer.addLayer(entry.marker);
  });
}

// ==========================================================================
// DOM References
// ==========================================================================
const btnHeaderBack = document.getElementById('btn-header-back');
const headerCatIndicator = document.getElementById('header-cat-indicator');
const headerSearchWrap = document.getElementById('header-search-wrap');
const searchInput = document.getElementById('search-input');
const btnClearSearch = document.getElementById('btn-clear-search');
const detailPager = document.getElementById('detail-pager');
const detailPagerText = document.getElementById('detail-pager-text');
const btnPrevSchool = document.getElementById('btn-prev-school');
const btnNextSchool = document.getElementById('btn-next-school');
const btnLang = document.getElementById('btn-lang');
const btnShare = document.getElementById('btn-share');
const sharePopover = document.getElementById('share-popover');
const btnCopyLink = document.getElementById('btn-copy-link');
const shareCopiedMsg = document.getElementById('share-copied-msg');

const viewHomeEl = document.getElementById('view-home');
const viewListEl = document.getElementById('view-list');
const viewDetailEl = document.getElementById('view-detail');

const heroBannerEl = document.getElementById('hero-banner');
const btnToggleHero = document.getElementById('btn-toggle-hero');
const btnBrowseAll = document.getElementById('btn-browse-all');
const btnClearFilters = document.getElementById('btn-clear-filters');
const btnViewResults = document.getElementById('btn-view-results');
const filterListEl = document.getElementById('filter-list');

const btnBackFilters = document.getElementById('btn-back-filters');
const listMatchCountEl = document.getElementById('list-match-count');
const schoolListEl = document.getElementById('school-list');

const thumbPhotoBtn = document.getElementById('thumb-photo');
const thumbPhotoPreview = document.getElementById('thumb-photo-preview');
const thumbSatBtn = document.getElementById('thumb-satellite');
const thumbMapsEl = document.getElementById('thumb-maps');
const thumbVoiceBtn = document.getElementById('thumb-voice');

const photoPaneEl = document.getElementById('media-photo-pane');
const satPaneEl = document.getElementById('media-sat-pane');
const photoLoadingEl = document.getElementById('photo-loading');
const photoImgEl = document.getElementById('campus-photo-img');
const photoFallbackEl = document.getElementById('campus-photo-fallback');
const photoSourceEl = document.getElementById('campus-photo-source');
const btnOpenLightbox = document.getElementById('btn-open-lightbox');
const satIframeEl = document.getElementById('campus-sat-iframe');

const mediaLightboxEl = document.getElementById('media-lightbox');
const lightboxImgEl = document.getElementById('lightbox-img');
const lightboxCaptionEl = document.getElementById('lightbox-caption');
const btnCloseLightbox = document.getElementById('btn-close-lightbox');

const btnCollapseSidebar = document.getElementById('btn-collapse-sidebar');
const btnMobileSheet = document.getElementById('btn-mobile-sheet');
const btnLayersToggle = document.getElementById('btn-layers-toggle');
const layersPopoverEl = document.getElementById('layers-popover');

// ==========================================================================
// Speech Synthesis
// ==========================================================================
const speechSupported =
  'speechSynthesis' in window && typeof SpeechSynthesisUtterance !== 'undefined';

function stopSpeech() {
  if (speechSupported) window.speechSynthesis.cancel();
  isSpeaking = false;
  thumbVoiceBtn.classList.remove('is-speaking');
  thumbVoiceBtn.setAttribute('aria-pressed', 'false');
  document.getElementById('lbl-thumb-voice').textContent = t().thumbVoice;
}

function toggleSpeech() {
  if (!speechSupported || !currentNarration) return;
  if (isSpeaking) {
    stopSpeech();
    return;
  }
  window.speechSynthesis.cancel();
  const utter = new SpeechSynthesisUtterance(currentNarration);
  utter.lang = currentLang === 'en' ? 'en-US' : 'zh-TW';
  utter.onstart = () => {
    isSpeaking = true;
    thumbVoiceBtn.classList.add('is-speaking');
    thumbVoiceBtn.setAttribute('aria-pressed', 'true');
    document.getElementById('lbl-thumb-voice').textContent = t().thumbVoiceStop;
  };
  utter.onend = stopSpeech;
  utter.onerror = stopSpeech;
  isSpeaking = true;
  thumbVoiceBtn.classList.add('is-speaking');
  thumbVoiceBtn.setAttribute('aria-pressed', 'true');
  document.getElementById('lbl-thumb-voice').textContent = t().thumbVoiceStop;
  window.speechSynthesis.speak(utter);
}

// ==========================================================================
// Filtering & View State
// ==========================================================================
function hasActiveFilters() {
  return selectedRegions.size > 0 || selectedUnits.size > 0 || selectedCountries.size > 0;
}

function getFilteredSchools() {
  const q = searchQuery.trim().toLowerCase();
  return SISTER_SCHOOLS.filter((s) => {
    if (selectedRegions.size > 0 && !selectedRegions.has(s.region)) return false;
    if (selectedUnits.size > 0 && !selectedUnits.has(getUnitKey(s))) return false;
    if (selectedCountries.size > 0 && !selectedCountries.has(s.countryEn)) return false;
    if (!q) return true;
    return (
      s.nameZh.toLowerCase().includes(q) ||
      s.nameEn.toLowerCase().includes(q) ||
      s.countryZh.toLowerCase().includes(q) ||
      s.countryEn.toLowerCase().includes(q) ||
      s.cityZh.toLowerCase().includes(q) ||
      s.cityEn.toLowerCase().includes(q) ||
      s.typeZh.toLowerCase().includes(q) ||
      s.typeEn.toLowerCase().includes(q) ||
      s.summaryZh.toLowerCase().includes(q) ||
      s.summaryEn.toLowerCase().includes(q)
    );
  });
}

function setView(view) {
  currentView = view;
  document.body.dataset.view = view;

  viewHomeEl.classList.toggle('hidden', view !== 'home');
  viewListEl.classList.toggle('hidden', view !== 'list');
  viewDetailEl.classList.toggle('hidden', view !== 'detail');

  const isHome = view === 'home';
  const isDetail = view === 'detail';

  btnHeaderBack.classList.toggle('hidden', isHome);
  headerSearchWrap.classList.toggle('hidden', isDetail);
  detailPager.classList.toggle('hidden', !isDetail);
  headerCatIndicator.classList.toggle('hidden', !isDetail);

  // Ensure desktop sidebar opens automatically if user navigates to list or detail
  if (!isHome && document.body.classList.contains('sidebar-collapsed')) {
    document.body.classList.remove('sidebar-collapsed');
    btnCollapseSidebar.setAttribute('aria-expanded', 'true');
    setTimeout(() => map.invalidateSize(), 260);
  }
}

function updateFilterBarControls(filteredCount) {
  const txt = t();
  const active = hasActiveFilters();
  btnClearFilters.classList.toggle('hidden', !active);
  btnClearFilters.textContent = `| ${txt.clearAll}`;
  btnViewResults.classList.toggle('hidden', !active);
  btnViewResults.textContent = `${txt.resultsBtn} (${filteredCount})`;
}

function renderFilterList() {
  const txt = t();
  filterListEl.innerHTML = '';

  const addSectionLabel = (text) => {
    const lbl = document.createElement('div');
    lbl.className = 'filter-group-label';
    lbl.textContent = text;
    filterListEl.appendChild(lbl);
  };

  const addFilterRow = ({ checked, iconHtml, label, count, onToggle }) => {
    const row = document.createElement('label');
    row.className = `filter-row${checked ? ' is-checked' : ''}`;

    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.className = 'filter-checkbox';
    cb.checked = checked;
    cb.addEventListener('change', () => onToggle(cb.checked));

    const iconSlot = document.createElement('span');
    iconSlot.className = 'filter-icon-slot';
    iconSlot.innerHTML = iconHtml;

    const textEl = document.createElement('span');
    textEl.className = 'filter-label';
    textEl.textContent = label;
    textEl.title = label;

    const countEl = document.createElement('span');
    countEl.className = 'filter-count';
    countEl.textContent = String(count);

    row.append(cb, iconSlot, textEl, countEl);
    filterListEl.appendChild(row);
  };

  // Group 1: 7 Geographic Regions with Mapme-colored teardrop pins
  addSectionLabel(txt.sectionRegions);
  REGIONS.forEach((reg) => {
    const count = SISTER_SCHOOLS.filter((s) => s.region === reg.id).length;
    addFilterRow({
      checked: selectedRegions.has(reg.id),
      iconHtml: makeTeardropSvg(reg.color, 18),
      label: currentLang === 'en' ? reg.nameEn : reg.nameZh,
      count,
      onToggle: (on) => {
        if (on) selectedRegions.add(reg.id);
        else selectedRegions.delete(reg.id);
        onFilterChanged();
      }
    });
  });

  // Group 2: 2 Hosting Units with sky-blue circular SVG badges
  addSectionLabel(txt.sectionUnits);
  const oiaCount = SISTER_SCHOOLS.filter((s) => getUnitKey(s) === 'oia').length;
  const collegeCount = SISTER_SCHOOLS.length - oiaCount;
  [
    { key: 'oia', label: txt.unitOia, count: oiaCount },
    { key: 'college', label: txt.unitCollege, count: collegeCount }
  ].forEach((u) => {
    addFilterRow({
      checked: selectedUnits.has(u.key),
      iconHtml: makeUnitBadgeSvg(u.key),
      label: u.label,
      count: u.count,
      onToggle: (on) => {
        if (on) selectedUnits.add(u.key);
        else selectedUnits.delete(u.key);
        onFilterChanged();
      }
    });
  });

  // Group 3: 16 Countries/Areas sorted by count descending
  addSectionLabel(txt.sectionCountries);
  countryStats.forEach((c) => {
    addFilterRow({
      checked: selectedCountries.has(c.key),
      iconHtml: `<span class="sky-circle-badge">${c.code}</span>`,
      label: currentLang === 'en' ? c.nameEn : c.nameZh,
      count: c.count,
      onToggle: (on) => {
        if (on) selectedCountries.add(c.key);
        else selectedCountries.delete(c.key);
        onFilterChanged();
      }
    });
  });
}

function fitFilteredBounds() {
  const filtered = getFilteredSchools();
  if (filtered.length === 0) return;
  const bounds = L.latLngBounds(
    filtered.map((s) => pinCoords.get(s.id) || [s.lat, s.lng])
  );
  map.flyToBounds(bounds, {
    paddingTopLeft: [40, 40],
    paddingBottomRight: [40, 40],
    maxZoom: 8,
    duration: 0.8
  });
}

function resetWorldView() {
  map.flyTo(WORLD_CENTER, WORLD_ZOOM, { duration: 0.85 });
}

function onFilterChanged() {
  const filtered = getFilteredSchools();
  refreshMarkers(filtered);
  renderFlightRoutes();
  renderFilterList();
  updateFilterBarControls(filtered.length);
  renderSchoolCards(filtered);

  if (hasActiveFilters() || searchQuery.trim().length > 0) {
    fitFilteredBounds();
  } else {
    resetWorldView();
  }
}

function clearAllFilters() {
  selectedRegions.clear();
  selectedUnits.clear();
  selectedCountries.clear();
  searchQuery = '';
  searchInput.value = '';
  btnClearSearch.classList.add('hidden');
  onFilterChanged();
}

// ==========================================================================
// Lazy Card Thumbnails via IntersectionObserver
// ==========================================================================
let thumbObserver = null;

function setupThumbObserver() {
  if (thumbObserver) thumbObserver.disconnect();
  if (!('IntersectionObserver' in window)) return;

  thumbObserver = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        const box = entry.target;
        thumbObserver.unobserve(box);
        const schoolId = box.dataset.schoolId;
        const school = schoolMap.get(schoolId);
        if (!school) return;

        resolveCampusPhoto(school).then((res) => {
          if (!res?.url || !box.isConnected) return;
          const imgEl = box.querySelector('.card-thumb-img');
          if (!imgEl) return;
          imgEl.onload = () => imgEl.classList.add('is-loaded');
          imgEl.src = res.url;
        });
      });
    },
    { root: schoolListEl, rootMargin: '140px' }
  );
}

function renderSchoolCards(filtered = getFilteredSchools()) {
  const txt = t();
  listMatchCountEl.textContent = `${txt.matchingCountPrefix}${filtered.length}${txt.matchingCountSuffix}`;
  schoolListEl.innerHTML = '';
  setupThumbObserver();

  if (filtered.length === 0) {
    schoolListEl.innerHTML = `<div class="empty-state">${txt.emptyList}</div>`;
    return;
  }

  filtered.forEach((s) => {
    const reg = regionMap.get(s.region);
    const color = reg?.color || '#1d74d2';
    const unitKey = getUnitKey(s);
    const code = COUNTRY_CODES[s.countryEn] || s.countryEn.slice(0, 2).toUpperCase();
    const title = currentLang === 'en' ? s.nameEn : s.nameZh;
    const addr =
      currentLang === 'en' ? `${s.cityEn}, ${s.countryEn}` : `${s.countryZh}・${s.cityZh}`;
    const desc = currentLang === 'en' ? s.summaryEn : s.summaryZh;
    const unitShort =
      currentLang === 'en'
        ? unitKey === 'oia'
          ? 'OIA'
          : 'Dept/College'
        : unitKey === 'oia'
          ? '國際處'
          : '院系/中心';

    const card = document.createElement('button');
    card.type = 'button';
    card.className = `school-card${selectedSchoolId === s.id ? ' active' : ''}`;
    card.innerHTML = `
      <div class="card-main">
        <div class="card-cat-row">
          ${makeTeardropSvg(color, 14)}
          <span class="card-unit-pill">${unitShort}</span>
        </div>
        <div class="card-title">${title}</div>
        <div class="card-address">${addr}</div>
        <div class="card-snippet">${desc}</div>
      </div>
      <div class="card-thumb-box" data-school-id="${s.id}">
        <div class="card-thumb-fallback" style="background: linear-gradient(135deg, ${color}, #1e293b)">
          <span class="card-thumb-code">${code}</span>
          <span class="card-thumb-num">${s.num}</span>
        </div>
        <img class="card-thumb-img" alt="" loading="lazy" />
        <span class="card-thumb-count">+2</span>
      </div>
    `;

    card.addEventListener('mouseenter', () => {
      const entry = markerMap.get(s.id);
      if (entry && map.hasLayer(entry.marker)) {
        entry.marker.openTooltip();
      }
    });
    card.addEventListener('mouseleave', () => {
      const entry = markerMap.get(s.id);
      if (entry && selectedSchoolId !== s.id) {
        entry.marker.closeTooltip();
      }
    });
    card.addEventListener('click', () => selectSchool(s.id));

    schoolListEl.appendChild(card);

    if (thumbObserver) {
      const thumbBox = card.querySelector('.card-thumb-box');
      if (thumbBox) thumbObserver.observe(thumbBox);
    }
  });
}

// ==========================================================================
// Detail View, Media Tabs, Pager & Lightbox
// ==========================================================================
function setMediaTab(tab) {
  currentMediaTab = tab;
  const isPhoto = tab === 'photo';
  thumbPhotoBtn.classList.toggle('active', isPhoto);
  thumbPhotoBtn.setAttribute('aria-pressed', String(isPhoto));
  thumbSatBtn.classList.toggle('active', !isPhoto);
  thumbSatBtn.setAttribute('aria-pressed', String(!isPhoto));
  photoPaneEl.classList.toggle('hidden', !isPhoto);
  satPaneEl.classList.toggle('hidden', isPhoto);

  if (!isPhoto && selectedSchoolId) {
    const school = schoolMap.get(selectedSchoolId);
    if (school) {
      const targetSrc = buildSatelliteEmbedUrl(school);
      if (satIframeEl.src !== targetSrc) {
        satIframeEl.src = targetSrc;
      }
    }
  }
}

function showFallbackPhoto(school) {
  const txt = t();
  const reg = regionMap.get(school.region);
  currentPhotoUrl = '';
  btnOpenLightbox.classList.add('hidden');
  thumbPhotoPreview.classList.add('hidden');
  thumbPhotoPreview.removeAttribute('src');

  document.getElementById('fallback-badge').textContent = `${school.num} · ${
    currentLang === 'en' ? reg?.nameEn : reg?.nameZh
  }`;
  document.getElementById('fallback-title').textContent =
    currentLang === 'en' ? school.nameEn : school.nameZh;
  document.getElementById('fallback-hint').textContent = txt.photoFallbackHint;
  document.getElementById('btn-jump-sat').textContent = txt.btnJumpSat;
  photoFallbackEl.classList.remove('hidden');
}

async function loadCampusPhoto(school) {
  const reqId = ++currentPhotoReqId;
  const txt = t();
  currentPhotoUrl = '';

  photoLoadingEl.classList.remove('hidden');
  photoImgEl.classList.add('hidden');
  photoFallbackEl.classList.add('hidden');
  photoSourceEl.classList.add('hidden');
  btnOpenLightbox.classList.add('hidden');
  thumbPhotoPreview.classList.add('hidden');
  thumbPhotoPreview.removeAttribute('src');

  const res = await resolveCampusPhoto(school);
  if (reqId !== currentPhotoReqId) return;

  photoLoadingEl.classList.add('hidden');
  if (res?.url) {
    photoImgEl.onload = () => {
      if (reqId !== currentPhotoReqId) return;
      currentPhotoUrl = res.url;
      photoImgEl.classList.remove('hidden');
      photoSourceEl.textContent = res.source === 'local' ? txt.photoSourceLocal : txt.photoSourceWiki;
      photoSourceEl.classList.remove('hidden');
      btnOpenLightbox.classList.remove('hidden');
      thumbPhotoPreview.src = res.url;
      thumbPhotoPreview.classList.remove('hidden');
    };
    photoImgEl.onerror = () => {
      if (reqId !== currentPhotoReqId) return;
      showFallbackPhoto(school);
    };
    photoImgEl.alt = currentLang === 'en' ? school.nameEn : school.nameZh;
    photoImgEl.src = res.url;
  } else {
    showFallbackPhoto(school);
  }
}

function updateDetailPager() {
  if (!selectedSchoolId) return;
  const list = getFilteredSchools();
  const pool = list.some((s) => s.id === selectedSchoolId) ? list : SISTER_SCHOOLS;
  const idx = pool.findIndex((s) => s.id === selectedSchoolId);
  detailPagerText.textContent = `${idx + 1}/${pool.length}`;
}

function stepDetailSchool(delta) {
  const list = getFilteredSchools();
  const pool = list.some((s) => s.id === selectedSchoolId) ? list : SISTER_SCHOOLS;
  if (pool.length === 0) return;
  const curIdx = pool.findIndex((s) => s.id === selectedSchoolId);
  const nextIdx = (curIdx + delta + pool.length) % pool.length;
  selectSchool(pool[nextIdx].id);
}

function renderPlaceDetail(school) {
  const txt = t();
  const reg = regionMap.get(school.region);
  const km = haversineKm(NTCUST_HOME.lat, NTCUST_HOME.lng, school.lat, school.lng).toLocaleString();
  const regLabel = `${reg?.emoji || ''} ${currentLang === 'en' ? reg?.nameEn : reg?.nameZh}`;

  headerCatIndicator.innerHTML = makeTeardropSvg(reg?.color || '#1d74d2', 18);

  document.getElementById('detail-num-badge').textContent = school.num;
  document.getElementById('detail-region-badge').textContent = regLabel;
  document.getElementById('detail-title').textContent =
    currentLang === 'en' ? school.nameEn : school.nameZh;
  document.getElementById('detail-subtitle').textContent =
    currentLang === 'en' ? school.nameZh : school.nameEn;

  const locStr =
    currentLang === 'en' ? `${school.cityEn}, ${school.countryEn}` : `${school.countryZh}・${school.cityZh}`;
  const distStr =
    currentLang === 'en'
      ? `${txt.distancePrefix}${km}${txt.distanceSuffix}`
      : `${txt.distancePrefix}${km}${txt.distanceSuffix}`;
  document.getElementById('detail-address').textContent = `${locStr} · ${distStr}`;

  document.getElementById('detail-meta-region').textContent = regLabel;
  document.getElementById('detail-meta-unit').textContent =
    currentLang === 'en' ? school.typeEn : school.typeZh;
  document.getElementById('detail-meta-coords').textContent =
    `${school.lat.toFixed(4)}°, ${school.lng.toFixed(4)}°`;
  document.getElementById('detail-summary').textContent =
    currentLang === 'en' ? school.summaryEn : school.summaryZh;

  thumbMapsEl.href = buildGoogleMapsLink(school);
  document.getElementById('btn-detail-website').href = school.url || 'https://oia.nutc.edu.tw/';

  currentNarration =
    currentLang === 'en'
      ? `${school.nameEn}, located in ${school.cityEn}, ${school.countryEn}. Approximately ${km} kilometers from Taichung. ${school.summaryEn}`
      : `${school.nameZh}，位於${school.countryZh}${school.cityZh}，距離臺中科大約${km}公里。${school.summaryZh}`;

  updateDetailPager();
}

function selectSchool(id) {
  const school = schoolMap.get(id);
  if (!school) return;
  selectedSchoolId = id;
  stopSpeech();
  syncUrlState();

  const coords = pinCoords.get(id) || [school.lat, school.lng];
  const targetZoom = Math.max(map.getZoom(), 9);
  map.flyTo(coords, targetZoom, { duration: 0.85 });

  setView('detail');
  renderPlaceDetail(school);
  refreshMarkers(getFilteredSchools());
  renderFlightRoutes();
  renderSchoolCards(getFilteredSchools());

  // Make sure selected marker is added even if filter omitted it, or show tooltip briefly
  const entry = markerMap.get(id);
  if (entry) {
    if (!markersLayer.hasLayer(entry.marker)) {
      markersLayer.addLayer(entry.marker);
    }
    entry.marker.openTooltip();
  }

  satIframeEl.src = 'about:blank';
  setMediaTab('photo');
  loadCampusPhoto(school);
}

function openLightbox() {
  if (!currentPhotoUrl || !selectedSchoolId) return;
  const school = schoolMap.get(selectedSchoolId);
  if (!school) return;
  const name = currentLang === 'en' ? school.nameEn : school.nameZh;
  const loc =
    currentLang === 'en' ? `${school.cityEn}, ${school.countryEn}` : `${school.countryZh}・${school.cityZh}`;
  lightboxImgEl.src = currentPhotoUrl;
  lightboxImgEl.alt = name;
  lightboxCaptionEl.textContent = `${name} — ${loc}`;
  mediaLightboxEl.classList.remove('hidden');
}

function closeLightbox() {
  mediaLightboxEl.classList.add('hidden');
}

// ==========================================================================
// Language & Basemap Controls
// ==========================================================================
function setBasemap(key) {
  if (!basemaps[key] || key === currentBasemap) return;
  map.removeLayer(basemaps[currentBasemap]);
  basemaps[key].addTo(map);
  currentBasemap = key;
  document.body.dataset.basemap = key;
  document.querySelectorAll('.basemap-tile').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.basemap === key);
  });
}

function applyLanguage(lang) {
  currentLang = lang === 'en' ? 'en' : 'zh';
  const txt = t();
  document.documentElement.lang = currentLang === 'en' ? 'en' : 'zh-Hant';
  document.title = txt.pageTitle;
  syncUrlState();

  document.getElementById('brand-top-title').textContent = txt.brandTopTitle;
  document.getElementById('brand-sub-title').textContent = txt.brandSubTitle;
  document.getElementById('hero-title').textContent = txt.heroTitle;
  document.getElementById('hero-subtitle').textContent = txt.heroSubtitle;
  btnBrowseAll.textContent = txt.heroCta;
  searchInput.placeholder = txt.searchPlaceholder;
  btnClearSearch.title = txt.clearSearchTitle;
  btnLang.textContent = txt.langBtn;
  btnLang.title = txt.langBtnTitle;
  btnShare.title = txt.shareBtnTitle;
  btnHeaderBack.title = txt.backBtnTitle;
  document.getElementById('lbl-share-title').textContent = txt.shareTitle;
  document.getElementById('lbl-copy-link').textContent = txt.copyLink;
  document.getElementById('lbl-oia-link').textContent = txt.oiaLinkLabel;
  shareCopiedMsg.textContent = txt.copied;

  document.getElementById('lbl-filters-heading').textContent = txt.filtersHeading;
  btnBackFilters.textContent = `‹ ${txt.backToFilters}`;

  document.getElementById('photo-loading').textContent = txt.photoLoading;
  document.getElementById('lbl-thumb-photo').textContent = txt.thumbPhoto;
  document.getElementById('lbl-thumb-sat').textContent = txt.thumbSat;
  document.getElementById('lbl-thumb-maps').textContent = txt.thumbMaps;
  document.getElementById('lbl-thumb-voice').textContent = isSpeaking ? txt.thumbVoiceStop : txt.thumbVoice;
  btnOpenLightbox.title = txt.lightboxBtnTitle;
  btnCloseLightbox.title = txt.closeLightboxTitle;

  document.getElementById('lbl-meta-region').textContent = txt.labelRegion;
  document.getElementById('lbl-meta-unit').textContent = txt.labelAgreement;
  document.getElementById('lbl-meta-coords').textContent = txt.labelCoords;
  document.getElementById('lbl-detail-overview').textContent = txt.labelOverview;
  document.getElementById('btn-detail-website').textContent = txt.detailCta;

  document.getElementById('btn-zoom-in').title = txt.zoomInTitle;
  document.getElementById('btn-zoom-out').title = txt.zoomOutTitle;
  document.getElementById('btn-reset-world').title = txt.resetWorldTitle;
  document.getElementById('btn-home-taichung').title = txt.homeTaichungTitle;
  btnLayersToggle.title = txt.layersTitle;
  btnCollapseSidebar.title = txt.collapseSidebarTitle;

  document.getElementById('lbl-layers-title').textContent = txt.layersTitle;
  document.getElementById('lbl-map-standard').textContent = txt.mapStandard;
  document.getElementById('lbl-map-satellite').textContent = txt.mapSatellite;
  document.getElementById('lbl-map-dark').textContent = txt.mapDark;
  document.getElementById('lbl-chk-routes').textContent = txt.chkRoutes;
  document.getElementById('brand-attribution-pill').textContent = txt.attributionPill;

  const homeTextEl = document.getElementById('home-pin-text');
  if (homeTextEl) homeTextEl.textContent = txt.homeTooltip;

  // Update marker tooltips
  markerMap.forEach(({ marker, school }) => {
    const tip =
      currentLang === 'en'
        ? `${school.nameEn} · ${school.countryEn}`
        : `${school.nameZh} · ${school.countryZh}`;
    marker.setTooltipContent(tip);
  });

  const filtered = getFilteredSchools();
  renderFilterList();
  updateFilterBarControls(filtered.length);
  renderSchoolCards(filtered);

  if (selectedSchoolId) {
    const s = schoolMap.get(selectedSchoolId);
    if (s) renderPlaceDetail(s);
  }
}

// ==========================================================================
// Event Bindings
// ==========================================================================
btnToggleHero.addEventListener('click', () => {
  isHeroCollapsed = !isHeroCollapsed;
  heroBannerEl.classList.toggle('collapsed', isHeroCollapsed);
  btnToggleHero.classList.toggle('is-collapsed', isHeroCollapsed);
  btnToggleHero.setAttribute('aria-expanded', String(!isHeroCollapsed));
});

btnBrowseAll.addEventListener('click', () => {
  renderSchoolCards(getFilteredSchools());
  setView('list');
});

btnViewResults.addEventListener('click', () => {
  renderSchoolCards(getFilteredSchools());
  setView('list');
});

btnClearFilters.addEventListener('click', clearAllFilters);

btnBackFilters.addEventListener('click', () => {
  selectedSchoolId = null;
  stopSpeech();
  syncUrlState();
  setView('home');
  refreshMarkers(getFilteredSchools());
  renderFlightRoutes();
});

btnHeaderBack.addEventListener('click', () => {
  if (currentView === 'detail') {
    stopSpeech();
    selectedSchoolId = null;
    syncUrlState();
    setView('list');
    refreshMarkers(getFilteredSchools());
    renderFlightRoutes();
  } else if (currentView === 'list') {
    setView('home');
  }
});

searchInput.addEventListener('input', () => {
  searchQuery = searchInput.value;
  btnClearSearch.classList.toggle('hidden', searchQuery.trim().length === 0);

  const filtered = getFilteredSchools();
  refreshMarkers(filtered);
  renderFlightRoutes();
  updateFilterBarControls(filtered.length);
  renderSchoolCards(filtered);

  if (searchQuery.trim().length > 0 && currentView === 'home') {
    setView('list');
  }
});

btnClearSearch.addEventListener('click', () => {
  searchQuery = '';
  searchInput.value = '';
  btnClearSearch.classList.add('hidden');
  onFilterChanged();
  searchInput.focus();
});

btnPrevSchool.addEventListener('click', () => stepDetailSchool(-1));
btnNextSchool.addEventListener('click', () => stepDetailSchool(1));

thumbPhotoBtn.addEventListener('click', () => setMediaTab('photo'));
thumbSatBtn.addEventListener('click', () => setMediaTab('satellite'));
document.getElementById('btn-jump-sat').addEventListener('click', () => setMediaTab('satellite'));
thumbVoiceBtn.addEventListener('click', toggleSpeech);

btnOpenLightbox.addEventListener('click', openLightbox);
photoImgEl.addEventListener('click', openLightbox);
btnCloseLightbox.addEventListener('click', closeLightbox);
mediaLightboxEl.addEventListener('click', (e) => {
  if (e.target === mediaLightboxEl) closeLightbox();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !mediaLightboxEl.classList.contains('hidden')) {
    closeLightbox();
  }
});

// Desktop Sidebar Collapse Tab
btnCollapseSidebar.addEventListener('click', () => {
  const collapsed = document.body.classList.toggle('sidebar-collapsed');
  btnCollapseSidebar.setAttribute('aria-expanded', String(!collapsed));
  setTimeout(() => map.invalidateSize(), 260);
});

// Mobile Sheet Handle (Cycles Default 48vh -> Expanded 82vh -> Minimized -> Default)
btnMobileSheet.addEventListener('click', () => {
  const isExp = document.body.classList.contains('mobile-expanded');
  const isMin = document.body.classList.contains('mobile-minimized');
  document.body.classList.remove('mobile-expanded', 'mobile-minimized');
  if (!isExp && !isMin) {
    document.body.classList.add('mobile-expanded');
  } else if (isExp) {
    document.body.classList.add('mobile-minimized');
  }
});

// Share Popover
btnShare.addEventListener('click', (e) => {
  e.stopPropagation();
  const isHidden = sharePopover.classList.toggle('hidden');
  btnShare.setAttribute('aria-expanded', String(!isHidden));
  layersPopoverEl.classList.add('hidden');
});

btnCopyLink.addEventListener('click', async () => {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(window.location.href);
    }
  } catch {
    // Fallback silent ignore if clipboard blocked on non-HTTPS
  }
  shareCopiedMsg.classList.remove('hidden');
  setTimeout(() => shareCopiedMsg.classList.add('hidden'), 2000);
});

// Map Controls & Layers Popover
document.getElementById('btn-zoom-in').addEventListener('click', () => map.zoomIn());
document.getElementById('btn-zoom-out').addEventListener('click', () => map.zoomOut());
document.getElementById('btn-reset-world').addEventListener('click', resetWorldView);
document.getElementById('btn-home-taichung').addEventListener('click', () => {
  map.flyTo([NTCUST_HOME.lat, NTCUST_HOME.lng], 7, { duration: 0.85 });
});

btnLayersToggle.addEventListener('click', (e) => {
  e.stopPropagation();
  const isHidden = layersPopoverEl.classList.toggle('hidden');
  btnLayersToggle.setAttribute('aria-expanded', String(!isHidden));
  sharePopover.classList.add('hidden');
});

document.addEventListener('click', (e) => {
  if (!e.target.closest('.layers-anchor')) {
    layersPopoverEl.classList.add('hidden');
    btnLayersToggle.setAttribute('aria-expanded', 'false');
  }
  if (!e.target.closest('.share-wrap')) {
    sharePopover.classList.add('hidden');
    btnShare.setAttribute('aria-expanded', 'false');
  }
});

document.querySelectorAll('.basemap-tile').forEach((btn) => {
  btn.addEventListener('click', () => setBasemap(btn.dataset.basemap));
});

document.getElementById('chk-routes').addEventListener('change', (e) => {
  showRoutes = e.target.checked;
  renderFlightRoutes();
});

btnLang.addEventListener('click', () => {
  stopSpeech();
  applyLanguage(currentLang === 'en' ? 'zh' : 'en');
});

// ==========================================================================
// Init
// ==========================================================================
applyLanguage(currentLang);
refreshMarkers(SISTER_SCHOOLS);

const initialSchool = initialParams.get('school');
if (initialSchool && schoolMap.has(initialSchool)) {
  selectSchool(initialSchool);
} else {
  setView('home');
}
