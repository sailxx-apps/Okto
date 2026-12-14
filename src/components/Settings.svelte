<script lang="ts">
  import { onMount } from 'svelte';
  import { glassGlide } from '../lib/glassGlide';
  import Sheet from './Sheet.svelte';
  import Account from './Account.svelte';
  import ProfileSheet from './ProfileSheet.svelte';
  import SettingsGroup from './SettingsGroup.svelte';
  import Icon from './Icon.svelte';
  import { FLAGS } from './Nav.svelte';
  import { store } from '../lib/store.svelte';
  import { OPTIONAL_SECTIONS, THEMES, type OptionalSection, type Theme, type PomoCfg } from '../lib/model';
  import { cleanLogin } from '../lib/github';
  import { cleanLeetUser } from '../lib/leetstats';
  import { sync } from '../lib/sync.svelte';
  import { buzz, chime, notifyGranted, requestNotify, systemNotify, unlockAudio, vibrationSupported } from '../lib/alerts';
  import { saveDeviceBackup } from '../lib/backup';
  import { isBundledAndroid } from '../lib/android';
  import { readDeviceBackup } from '../lib/restoreArchive';
  import { planRestore, type RestorePlan } from '../lib/restorePlan';
  import { addRestoredFiles } from '../lib/files';
  import { connectDrive, disableDrive, downloadDriveCopy, driveStatus, listDriveCopies, type DriveCopy, type DriveStatus } from '../lib/autoBackup';

  let { onclose }: { onclose: () => void } = $props();
  let profile = $state(false);
  let backupBusy = $state(false);
  let restoreInput: HTMLInputElement;
  let restoreBusy = $state(false);
  let restorePlan = $state<RestorePlan | null>(null);
  let restoreExpected = '';
  let drive = $state<DriveStatus | null>(null);
  let driveBusy = $state(false);
  let driveCopies = $state<DriveCopy[] | null>(null);
  onMount(() => { if (isBundledAndroid) void driveStatus().then(s => drive = s).catch(() => {}); });
  async function connectBackupDrive() {
    driveBusy = true;
    try { drive = await connectDrive() ?? drive; }
    catch { store.toast(store.lang === 'ru' ? 'Не удалось подключить Диск' : 'Could not connect Drive'); }
    finally { driveBusy = false; }
  }
  async function listBackups() {
    driveBusy = true;
    try { driveCopies = await listDriveCopies(); drive = await driveStatus(); }
    catch { store.toast(store.lang === 'ru' ? 'Не удалось получить копии с Диска' : 'Could not list Drive backups'); }
    finally { driveBusy = false; }
  }
  async function prepareRestore(file: Blob) {
    restorePlan = null;
    restoreExpected = '';
    restoreBusy = true;
    try {
      const archive = await readDeviceBackup(file);
      const current = store.snapshot();
      restoreExpected = JSON.stringify(current);
      restorePlan = planRestore(current, archive.data, archive.files);
    } catch { store.toast(store.lang === 'ru' ? 'Копия повреждена, не поддерживается или слишком велика.' : 'Backup is damaged, unsupported, or too large.'); }
    finally { restoreBusy = false; }
  }
  async function selectDriveBackup(id: string) {
    if (driveBusy || restoreBusy) return;
    driveBusy = true;
    try { const file = await downloadDriveCopy(id); driveCopies = null; await prepareRestore(file); }
    catch { store.toast(store.lang === 'ru' ? 'Не удалось скачать копию' : 'Could not download backup'); }
    finally { driveBusy = false; }
  }
  async function chooseRestore(e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file || restoreBusy) return;
    await prepareRestore(file);
  }
  async function applyRestore() {
    if (!restorePlan || restoreBusy) return;
    restoreBusy = true;
    try {
      await addRestoredFiles(restorePlan.files);
      const notified = store.applyRestore(restorePlan, restoreExpected);
      restorePlan = null;
      store.toast(notified ? (store.lang === 'ru' ? 'Записи добавлены' : 'Entries restored') : (store.lang === 'ru' ? 'Записи сохранены на устройстве; проверьте синхронизацию.' : 'Entries saved on this device; check sync.'));
    } catch { store.toast(store.lang === 'ru' ? 'Восстановление не завершено. Выберите копию снова.' : 'Restore was not completed. Select the backup again.'); restorePlan = null; }
    finally { restoreBusy = false; }
  }
  async function backupDevice() {
    if (backupBusy) return;
    backupBusy = true;
    try {
      const snapshot = JSON.parse(JSON.stringify({ data: store.data, device: store.device }));
      if (await saveDeviceBackup(snapshot)) store.toast(isBundledAndroid ? (store.lang === 'ru' ? 'Копия сохранена' : 'Backup saved') : (store.lang === 'ru' ? 'Скачивание началось' : 'Download started'));
    } catch {
      store.toast(store.lang === 'ru' ? 'Не удалось сохранить копию. Проверьте память и доступ к файлам.' : 'Backup failed. Check storage and file access.');
    } finally { backupBusy = false; }
  }
  const s = $derived(store.data.settings);
  const themes = Object.entries(THEMES) as [Theme, [string, string]][];
  const SECTION_LABEL: Record<OptionalSection, 'navCalls' | 'navNotes' | 'navHealth' | 'navFinance' | 'navFocus'> = { calls: 'navCalls', notes: 'navNotes', health: 'navHealth', finance: 'navFinance', focus: 'navFocus' };

  let ghDraft = $state(store.data.settings.github);
  let ghBad = $state(false);
  let lcDraft = $state(store.data.settings.leetcodeUser);
  let lcBad = $state(false);
  function setLeet() {
    const v = cleanLeetUser(lcDraft);
    lcBad = !!lcDraft.trim() && !v;
    if (lcBad) return;
    lcDraft = v;
    store.updateSettings({ leetcodeUser: v });
  }
  function setGithub() {
    const v = cleanLogin(ghDraft);
    ghBad = !!ghDraft.trim() && !v;
    if (ghBad) return;
    ghDraft = v;
    store.updateSettings({ github: v });
  }

  async function toggleNotify(e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    if (!input.checked) { store.setDevice({ notify: false }); return; }
    const perm = await requestNotify();
    if (perm === 'granted') { store.setDevice({ notify: true }); systemNotify('Okto', store.t('notifyOn')); }
    else {
      input.checked = false;
      store.setDevice({ notify: false });
      store.toast(perm === 'unsupported' ? store.t('notifyUnsupported') : store.t('notifyDenied'));
    }
  }

  const customFields: [keyof PomoCfg, 'focus' | 'shortBreak' | 'longBreak' | 'every', number, number][] = [
    ['work', 'focus', 1, 180], ['short', 'shortBreak', 1, 60], ['long', 'longBreak', 1, 90], ['every', 'every', 2, 12],
  ];
  function setCustom(key: keyof PomoCfg, min: number, max: number, e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    const v = parseInt(input.value, 10);
    if (Number.isInteger(v) && v >= min && v <= max) {
      store.updateSettings({ pomo: { ...s.pomo, custom: { ...s.pomo.custom, [key]: v } } });
      if (s.pomo.preset === 'custom' && !store.pomoRunning()) store.setDevice({ pomo: { ...store.device.pomo, remaining: null } });
    } else input.value = String(s.pomo.custom[key]);
  }
</script>

<Sheet title={store.t('settings')} {onclose} top>
  <SettingsGroup id="backup" icon="file" title={store.lang === 'ru' ? 'Резервная копия' : 'Backup'}>
    {#if isBundledAndroid}
      <p class="sub">{drive?.account ? (store.lang === 'ru' ? `Google Диск: ${drive.account}. Копии создаются при работе приложения и загружаются при подключении к интернету.` : `Google Drive: ${drive.account}. Backups are prepared while the app runs and uploaded when online.`) : (store.lang === 'ru' ? 'Автоматическое копирование на Google Диск выключено.' : 'Automatic Google Drive backup is off.')}</p>
      {#if drive?.account && !drive.lastSuccess}<p class="sub">{store.lang === 'ru' ? 'Первая копия ещё не подтверждена.' : 'The first backup has not been confirmed yet.'}</p>{/if}
      {#if drive?.account && drive.lastSuccess}<p class="sub">{store.lang === 'ru' ? 'Последняя копия: ' : 'Last backup: '}{new Date(drive.lastSuccess).toLocaleString()}</p>{/if}
      {#if drive?.needsAuthorization || (drive && drive.lastFailure > drive.lastSuccess)}<p class="sub">{store.lang === 'ru' ? 'Проверьте доступ, интернет и место на Диске.' : 'Check Drive access, connection and storage.'}</p>{/if}
      <button class="line-btn wide" type="button" disabled={driveBusy} onclick={connectBackupDrive}>{drive?.account ? (store.lang === 'ru' ? 'Сменить аккаунт Диска' : 'Change Drive account') : (store.lang === 'ru' ? 'Подключить Google Диск' : 'Connect Google Drive')}</button>
      {#if drive?.account}
        <button class="line-btn wide" type="button" disabled={driveBusy} onclick={listBackups}>{store.lang === 'ru' ? 'Копии на Диске' : 'Drive backups'}</button>
        <button class="line-btn wide" type="button" disabled={driveBusy} onclick={async () => { driveBusy = true; try { await disableDrive(); drive = await driveStatus(); driveCopies = null; } finally { driveBusy = false; } }}>{store.lang === 'ru' ? 'Отключить автокопирование' : 'Turn off automatic backup'}</button>
      {/if}
      {#if driveCopies}
        {#if driveCopies.length === 0}<p class="sub">{store.lang === 'ru' ? 'Копий пока нет' : 'No backups found'}</p>{/if}
        {#each driveCopies as copy (copy.id)}<button class="line-btn wide" type="button" disabled={driveBusy || restoreBusy} onclick={() => selectDriveBackup(copy.id)}>{copy.createdAt ? new Date(copy.createdAt).toLocaleString() : copy.name}</button>{/each}
      {/if}
    {/if}
    <p class="sub">{store.lang === 'ru' ? 'Данные и вложения этого устройства сохраняются в ZIP без пароля. Выберите защищённое место. Файлы с других устройств не входят в копию.' : 'Data and attachments on this device are saved in an unencrypted ZIP. Choose a secure location. Files on other devices are not included.'}</p>
    <button class="line-btn wide" type="button" disabled={backupBusy} onclick={backupDevice}>{backupBusy ? (store.lang === 'ru' ? 'Сохранение…' : 'Saving…') : (store.lang === 'ru' ? 'Сохранить копию' : 'Save backup')}</button>
    <p class="sub">{store.lang === 'ru' ? 'Восстановление поддерживает копии до 128 МБ данных.' : 'Restore supports backups with up to 128 MB of data.'}</p>
    <input bind:this={restoreInput} type="file" accept=".zip,application/zip" hidden onchange={chooseRestore} />
    <button class="line-btn wide" type="button" disabled={restoreBusy || backupBusy} onclick={() => restoreInput.click()}>{restoreBusy ? (store.lang === 'ru' ? 'Проверка…' : 'Checking…') : (store.lang === 'ru' ? 'Выбрать копию для восстановления' : 'Choose backup to restore')}</button>
    {#if restorePlan}
      <p class="sub">{store.lang === 'ru' ? `Будет добавлено записей: ${restorePlan.changes.length}. Текущие записи сохранятся, возможны дубликаты. Показатели здоровья (${restorePlan.healthConflicts}) и настройки не изменятся; недоступных файлов: ${restorePlan.missingFiles}. Синхронизация может отправить новые записи в аккаунт.` : `Entries to add: ${restorePlan.changes.length}. Current entries are kept; duplicates are possible. Health records (${restorePlan.healthConflicts}) and settings remain unchanged; unavailable files: ${restorePlan.missingFiles}. New entries may sync to your account.`}</p>
      <button class="line-btn wide" type="button" disabled={restoreBusy} onclick={applyRestore}>{store.lang === 'ru' ? 'Добавить записи из копии' : 'Add entries from backup'}</button>
      <button class="line-btn wide" type="button" disabled={restoreBusy} onclick={() => restorePlan = null}>{store.lang === 'ru' ? 'Отмена' : 'Cancel'}</button>
    {/if}
  </SettingsGroup>
  <SettingsGroup id="account" icon="sync" title={store.t('account')} summary={sync.user ? sync.user.name || sync.user.email : !sync.authReady ? store.t('checkingAccount') : sync.state === 'off' ? store.t('syncOff') : sync.state === 'error' ? store.t('syncError') : store.t('syncSignedOut')}>
    <Account />
  </SettingsGroup>

  <SettingsGroup id="profile" icon="user" title={store.t('profile')} summary={s.name || store.t('namePh')}>
    <label class="switch"><span>{store.t('showGreeting')}</span><input type="checkbox" checked={s.showGreeting} onchange={(e) => store.updateSettings({ showGreeting: e.currentTarget.checked })} /><i></i></label>
    <button class="line-btn wide" type="button" onclick={() => (profile = true)}>{s.name || store.t('namePh')} · {store.t('editGreeting')}</button>
  </SettingsGroup>

  <SettingsGroup id="github" icon="github" title="GitHub" summary={s.github || '—'}>
    <label class="field"><input type="text" bind:value={ghDraft} placeholder={store.t('ghUserPh')} autocapitalize="none" autocomplete="off" spellcheck="false" aria-invalid={ghBad} onchange={setGithub} /></label>
    <p class="sub">{ghBad ? store.t('ghBad') : store.t('ghHint')}</p>
  </SettingsGroup>

  <SettingsGroup id="leetcode" icon="code" title="LeetCode" summary={s.leetcodeUser || '—'}>
    <label class="field"><input type="text" bind:value={lcDraft} placeholder={store.t('lcUserPh')} autocapitalize="none" autocomplete="off" spellcheck="false" aria-invalid={lcBad} onchange={setLeet} /></label>
    <p class="sub">{lcBad ? store.t('lcBad') : store.t('lcStatHint')}</p>
  </SettingsGroup>

  <SettingsGroup id="language" icon="globe" title={store.t('language')} summary={s.lang === 'ru' ? 'Русский' : 'English'}>
    <div class="seg" use:glassGlide>
      {#each ['ru', 'en'] as const as l}
        <button type="button" aria-pressed={s.lang === l} onclick={() => store.updateSettings({ lang: l })}>{@html FLAGS[l]}{l === 'ru' ? 'Русский' : 'English'}</button>
      {/each}
    </div>
  </SettingsGroup>

  <SettingsGroup id="theme" icon="palette" title={store.t('theme')} summary={store.t('themes')[s.theme]}>
    <div class="themes" use:glassGlide>
      {#each themes as [key, [a, b]]}
        <button type="button" class="theme-opt" aria-pressed={s.theme === key} onclick={() => store.updateSettings({ theme: key })}>
          <i style:--a={a} style:--b={b}></i><span>{store.t('themes')[key]}</span>
        </button>
      {/each}
    </div>
  </SettingsGroup>

  <SettingsGroup id="sections" icon="layers" title={store.t('sections')} summary={OPTIONAL_SECTIONS.filter((x) => store.shows(x)).map((x) => store.t(SECTION_LABEL[x])).join(', ') || '—'}>
    {#each OPTIONAL_SECTIONS as section}
      <label class="switch"><span>{store.t(SECTION_LABEL[section])}</span><input type="checkbox" checked={store.shows(section)} onchange={(e) => store.toggleSection(section, e.currentTarget.checked)} /><i></i></label>
    {/each}
    <p class="sub">{store.t('sectionsHint')}</p>
  </SettingsGroup>

  <SettingsGroup id="alerts" icon="bell" title={store.t('alerts')} summary={[store.device.notify && notifyGranted() ? store.t('notifications') : '', s.sound ? store.t('soundLabel') : '', vibrationSupported && s.vibrate ? store.t('vibration') : ''].filter(Boolean).join(', ') || '—'}>
    <label class="switch"><span>{store.t('notifications')}</span><input type="checkbox" checked={store.device.notify && notifyGranted()} onchange={toggleNotify} /><i></i></label>
    <label class="switch"><span>{store.t('soundLabel')}</span><input type="checkbox" checked={s.sound} onchange={(e) => { unlockAudio(); store.updateSettings({ sound: e.currentTarget.checked }); if (e.currentTarget.checked) chime(1); }} /><i></i></label>
    {#if vibrationSupported}
      <label class="switch"><span>{store.t('vibration')}</span><input type="checkbox" checked={s.vibrate} onchange={(e) => { store.updateSettings({ vibrate: e.currentTarget.checked }); if (e.currentTarget.checked) buzz(20); }} /><i></i></label>
    {/if}
  </SettingsGroup>

  {#if store.shows('focus')}
    <SettingsGroup id="pomodoro" icon="tomato" title="Pomodoro" summary={store.t('pomo')[s.pomo.preset]}>
      <label class="switch"><span>{store.t('autoStart')}</span><input type="checkbox" checked={s.pomo.autoStart} onchange={(e) => store.updateSettings({ pomo: { ...s.pomo, autoStart: e.currentTarget.checked } })} /><i></i></label>
      <p class="sub">{store.t('customTitle')}</p>
      <div class="nums">
        {#each customFields as [key, label, min, max]}
          <label><span>{store.t(label)}</span><input type="number" {min} {max} inputmode="numeric" value={s.pomo.custom[key]} onchange={(e) => setCustom(key, min, max, e)} /></label>
        {/each}
      </div>
      <div class="links">
        <button class="link-btn" type="button" onclick={() => { store.setDevice({ stopwatch: { elapsed: 0, startedAt: null, laps: [] } }); store.toast(store.t('reset')); }}>{store.t('resetStopwatch')}</button>
      </div>
    </SettingsGroup>
  {/if}

  <a class="ask" href="https://t.me/arkhitkovv" target="_blank" rel="noopener noreferrer">
    <span class="chip"><Icon name="send" size={17} /></span>
    <span class="txt"><b>{store.t('askTg')}</b><small>{store.t('askTgSub')}</small></span>
    <span class="arrow"><Icon name="external" size={18} /></span>
  </a>

  <form method="dialog"><button class="solid-btn">{store.t('done')}</button></form>
</Sheet>
{#if profile}<ProfileSheet onclose={() => (profile = false)} />{/if}

<style>
  .wide { width: 100%; justify-items: start; padding: 0 16px; font-weight: 500; }
  .ask { display: flex; align-items: center; gap: 12px; margin-bottom: 14px; padding: 12px 14px; border-radius: 20px; color: var(--ink); text-decoration: none; background: var(--glass-fill); box-shadow: var(--glass-edge); }
  .ask:hover { box-shadow: inset 0 0 0 1px var(--key-edge); }
  @media (max-width: 560px) { .ask { margin-bottom: 8px; padding: 9px 12px; } }
  .ask .chip { display: grid; place-items: center; flex: 0 0 auto; width: 36px; height: 36px; border-radius: 50%; background: color-mix(in srgb, var(--ink) 8%, transparent); }
  .ask .chip :global(svg) { stroke-width: 2; }
  .ask .txt { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
  .ask b { font-size: 16px; font-weight: 600; }
  .ask small { color: var(--muted); font-size: 13px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .ask .arrow { display: grid; place-items: center; flex: 0 0 auto; width: 28px; height: 28px; border-radius: 50%; background: var(--ink); color: var(--bg); }
</style>
