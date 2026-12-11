// The site's starting configuration. Developers change it in the admin page; what they
// save there is stored in D1 and replaces the matching key here.

export const DEFAULT_CONFIG = {
  categories: [
    { id: 'playback', label: 'Playback' },
    { id: 'lossless', label: 'Lossless & audio sources' },
    { id: 'connect', label: 'Connect' },
    { id: 'downloads', label: 'Downloads & offline' },
    { id: 'library', label: 'Library & playlists' },
    { id: 'lyrics', label: 'Lyrics' },
    { id: 'search', label: 'Search & Home' },
    { id: 'account', label: 'Account & sign-in' },
    { id: 'settings', label: 'Settings' },
    { id: 'appearance', label: 'Appearance' },
    { id: 'widgets', label: 'Widgets & notifications' },
    { id: 'translations', label: 'Translations' },
    { id: 'new_feature', label: 'New feature', kinds: ['suggestion'] },
    { id: 'other', label: 'Other' },
  ],

  platforms: [
    { id: 'android', label: 'Android', questions: [
      { id: 'device', label: 'Device model', placeholder: 'Pixel 8', sensitive: true },
      { id: 'os_version', label: 'Android version', placeholder: '15' },
      { id: 'app_version', label: 'App version', placeholder: 'v1.2.0', version: true },
    ] },
    { id: 'android_tv', label: 'Android TV', questions: [
      { id: 'device', label: 'TV or box model', placeholder: 'Chromecast with Google TV', sensitive: true },
      { id: 'os_version', label: 'Android TV version', placeholder: '14' },
      { id: 'app_version', label: 'App version', placeholder: 'v1.2.0', version: true },
    ] },
    { id: 'wear', label: 'Wear OS', questions: [
      { id: 'device', label: 'Watch model', placeholder: 'Galaxy Watch 6', sensitive: true },
      { id: 'os_version', label: 'Wear OS version', placeholder: '5' },
      { id: 'app_version', label: 'App version', placeholder: 'v1.2.0', version: true },
    ] },
    { id: 'desktop', label: 'Desktop', questions: [
      { id: 'os_version', label: 'System and version', placeholder: 'Windows 11 24H2' },
      { id: 'app_version', label: 'App version', placeholder: 'v1.2.0', version: true },
    ] },
    { id: 'web', label: 'Web', questions: [
      { id: 'browser', label: 'Browser and version', placeholder: 'Firefox 133' },
    ] },
    { id: 'ios', label: 'iOS', questions: [
      { id: 'device', label: 'Device model', placeholder: 'iPhone 15', sensitive: true },
      { id: 'os_version', label: 'iOS version', placeholder: '18.1' },
      { id: 'app_version', label: 'App version', placeholder: 'v1.2.0', version: true },
    ] },
    // Not tied to a device: the Discord server, the website, or every platform at once.
    { id: 'other', label: 'Other', questions: [
      { id: 'where', label: 'Where', placeholder: 'Discord, the website, every platform…' },
    ] },
  ],

  // In order: the open ones are the steps of the bar, the closed ones end it.
  statuses: {
    bug: [
      { id: 'open', label: 'Open' },
      { id: 'confirmed', label: 'Confirmed' },
      { id: 'in_progress', label: 'In progress' },
      { id: 'fixed', label: 'Fixed', closed: true, done: true, version: true },
      { id: 'cant_reproduce', label: "Can't reproduce", closed: true },
      { id: 'wont_fix', label: "Won't fix", closed: true },
      { id: 'duplicate', label: 'Duplicate', closed: true, duplicate: true },
    ],
    suggestion: [
      { id: 'open', label: 'Open' },
      { id: 'planned', label: 'Planned' },
      { id: 'in_progress', label: 'In progress' },
      { id: 'done', label: 'Done', closed: true, done: true, version: true },
      { id: 'declined', label: 'Declined', closed: true },
      { id: 'duplicate', label: 'Duplicate', closed: true, duplicate: true },
    ],
  },

  forms: {
    bug: [
      { id: 'description', type: 'textarea', label: 'What happens', required: true, max: 5000, rows: 4,
        hint: 'Describe the bug in a few sentences' },
      { id: 'steps', type: 'textarea', label: 'Steps to reproduce', required: true, max: 5000, rows: 4,
        placeholder: '1. Open a song\n2. Seek to the middle\n3. …' },
      { id: 'expected', type: 'textarea', label: 'What should happen', required: true, max: 3000, rows: 2 },
      { id: 'media', type: 'files', label: 'Screenshots or a recording', accept: ['image', 'video'], max: 5, recommended: true, sensitive: true,
        hint: 'A screenshot or a short recording helps the most' },
      { id: 'log', type: 'log', label: 'App log', max: 200000, sensitive: true,
        hint: 'Paste the text from Copy log in the app, or attach the file' },
    ],
    suggestion: [
      { id: 'problem', type: 'textarea', label: 'What problem does it solve', required: true, max: 5000, rows: 4 },
      { id: 'proposal', type: 'textarea', label: 'How could it work', required: true, max: 5000, rows: 4 },
      { id: 'media', type: 'files', label: 'Images or sketches', accept: ['image'], max: 5 },
    ],
  },
};

export const CONFIG_KEYS = Object.keys(DEFAULT_CONFIG);
