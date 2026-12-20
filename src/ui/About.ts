/**
 * "About & credits" dialog: data sources, texture licences and software credits. The CC BY 4.0
 * textures require attribution; NASA/JPL data is public domain but credited as a courtesy;
 * CelesTrak asks for attribution.
 */
const REPO_URL: string | undefined = import.meta.env.VITE_REPO_URL;

const a = (href: string, text: string) => `<a href="${href}" target="_blank" rel="noopener">${text}</a>`;

export class AboutDialog {
  private readonly dialog: HTMLDialogElement;

  constructor(root: HTMLElement) {
    this.dialog = document.createElement('dialog');
    this.dialog.className = 'about';
    this.dialog.innerHTML = `
      <form method="dialog"><button class="about-close" title="Close (Esc)">✕</button></form>
      <h2>planetarium</h2>
      <p>
        A real-time 3-D model of the solar system: planets, all ~460 known moons, 1.6 million asteroids, 4,000 comets
        and ~20,000 artificial satellites, at any date between 1550 and 2650.
        Positions are computed from published orbits, not animated by hand.
      </p>
      <p class="muted">
        <b>Learn</b> (left, under Reset): jump to equinoxes, solstices, eclipses, oppositions and conjunctions,
        each framed with a short explanation; show the ecliptic, the celestial equator with its RA/Dec grid,
        and the galactic plane; or stand at Earth’s centre and watch the sky. Event times are computed with
        ${a('https://github.com/cosinekitty/astronomy', 'Astronomy Engine')}.
      </p>
      <p class="muted">
        Keys: <b>/</b> search · <b>Space</b> pause · <b>← →</b> or <b>[ ]</b> slower / faster (slowing down past
        real time runs backwards) · <b>N</b> now · <b>W A S D</b> move the view (Shift: faster; click the body to recentre) · <b>0–9</b> Sun…Pluto · <b>Esc</b> clear selection or leave the view from Earth. The address bar
        holds a link to the current view.
      </p>

      <h3>Data</h3>
      <ul>
        <li>Planets, Sun and Moon: ${a('https://ssd.jpl.nasa.gov/planets/eph_export.html', 'JPL DE440')} planetary
          ephemeris (NASA/JPL-Caltech), refitted to 0.5 km. While it
          loads: VSOP87 via ${a('https://github.com/cosinekitty/astronomy', 'Astronomy Engine')}.</li>
        <li>Moons: Galilean moons from Astronomy Engine; others from
          ${a('https://ssd.jpl.nasa.gov/sats/elem/', 'JPL mean orbital elements')} calibrated against
          ${a('https://ssd.jpl.nasa.gov/horizons/', 'JPL Horizons')}; sizes from
          ${a('https://ssd.jpl.nasa.gov/sats/phys_par/', 'JPL satellite physical parameters')}. The small irregular moons
          start from their Horizons orbit in 2025 and are approximate decades away from it.</li>
        <li>Asteroids and comets: ${a('https://ssd.jpl.nasa.gov/tools/sbdb_query.html', 'JPL Small-Body Database')}.
          Two-body orbits: accurate to ~0.0001 AU near the catalog epoch, drifting over years.</li>
        <li>Artificial satellites: orbital elements and catalog data courtesy of
          ${a('https://celestrak.org', 'CelesTrak')}, propagated with SGP4
          (${a('https://github.com/shashwatak/satellite-js', 'satellite.js')}). Historical element sets
          (one per week): ${a('https://www.space-track.org', 'Space-Track.org')}, courtesy of USSPACECOM. A satellite
          without an element set close enough in time to trust (~30 days in low orbit) is not drawn.</li>
      </ul>

      <h3>Textures</h3>
      <ul>
        <li>Earth: ${a('https://visibleearth.nasa.gov/images/57752', 'NASA Visible Earth, Blue Marble')} (public domain).</li>
        <li>Moon, Mercury, Venus, Mars, Jupiter, Saturn, Uranus, Neptune, Earth's night lights and clouds:
          ${a('https://www.solarsystemscope.com/textures/', 'Solar System Scope')}, licensed
          ${a('https://creativecommons.org/licenses/by/4.0/', 'CC BY 4.0')} (resized and re-encoded).</li>
        <li>Moons: Caltech/JPL/USGS Voyager and Viking global mosaics, via
          ${a('https://maps.jpl.nasa.gov/', 'JPL Solar System Simulator')} (unimaged areas filled with a neutral tone).</li>
        <li>Phobos and Deimos shapes: Ernst et al. (2023), via the
          ${a('https://sbmt.jhuapl.edu/shared-files/', 'JHU/APL Small Body Mapping Tool')}.</li>
        <li>Milky Way: ${a('https://svs.gsfc.nasa.gov/4851/', 'NASA/Goddard Scientific Visualization Studio, Deep Star Maps 2020')}
          (Ernie Wright; from Hipparcos-2, Tycho-2 and Gaia DR2), stretched for display.</li>
        <li>Stars: ${a('https://vizier.cds.unistra.fr/viz-bin/VizieR?-source=I/311', 'Hipparcos, the New Reduction')}
          (van Leeuwen 2007, ESA), all stars brighter than magnitude 8.5, via VizieR (CDS, Strasbourg).</li>
        <li>Asteroid composition: spectral types and albedos from the JPL Small-Body Database; elsewhere the belt's
          compositional gradient (DeMeo &amp; Carry 2014).</li>
        <li>Short descriptions in the panels: opening sentences of the linked
          ${a('https://en.wikipedia.org/', 'Wikipedia')} articles,
          ${a('https://creativecommons.org/licenses/by-sa/4.0/', 'CC BY-SA 4.0')}.</li>
        <li>Missions: curated list; trajectories from ${a('https://ssd.jpl.nasa.gov/horizons/', 'JPL Horizons')}; links to
          Wikipedia and ${a('https://nssdc.gsfc.nasa.gov/nmc/', 'NASA NSSDCA')}. Satellite links: ${a('https://www.n2yo.com/', 'N2YO')}.</li>
      </ul>

      <h3>Software</h3>
      <ul>
        <li>${a('https://threejs.org', 'three.js')} (MIT), Astronomy Engine by Don Cross (MIT),
          satellite.js (MIT).</li>
        ${REPO_URL ? `<li>Source code: ${a(REPO_URL, REPO_URL.replace(/^https:\/\//, ''))}</li>` : ''}
      </ul>

      <p class="muted">For education and fun — not for navigation, observation planning or collision assessment.</p>
    `;
    root.append(this.dialog);
    root.querySelectorAll('.about-open').forEach((el) => el.addEventListener('click', () => this.open()));
    // Click on the backdrop closes.
    this.dialog.addEventListener('click', (ev) => {
      if (ev.target === this.dialog) this.dialog.close();
    });
  }

  open(): void {
    this.dialog.showModal();
  }
}
