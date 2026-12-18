<script lang="ts">
  import Icon from './Icon.svelte';
  import { MIN_PASSWORD_LENGTH, newPasswordIssue } from '../lib/passwordPolicy';
  import { isBundledAndroid } from '../lib/android';
  import { store } from '../lib/store.svelte';
  import { sync } from '../lib/sync.svelte';

  let { firstLaunch = false, trayMigration = false }: { firstLaunch?: boolean; trayMigration?: boolean } = $props();
  type Mode = 'login' | 'register' | 'reset' | 'link';
  let mode = $state<Mode>('login');
  let email = $state('');
  let password = $state('');
  let busy = $state(false);
  let showPassword = $state(false);
  let message = $state('');
  let telegramCode = $state('');
  let telegramBusy = $state(false);
  let telegramMessage = $state('');
  async function telegramLink(code: string | null) {
    telegramBusy = true;
    telegramMessage = '';
    try {
      await sync.telegramLink(code);
      telegramCode = '';
      telegramMessage = code === null ? (ru ? 'Telegram отключён.' : 'Telegram disconnected.') :
        (ru ? 'Telegram подключён. Вернитесь в чат с ботом.' : 'Telegram connected. Return to the bot chat.');
    } catch {
      telegramMessage = ru ? 'Не удалось сохранить подключение. Запросите новый код в боте и проверьте соединение.' :
        'Could not save the connection. Request a new code in the bot and check your connection.';
    } finally { telegramBusy = false; }
  }
  const ru = $derived(store.lang === 'ru');
  let changedMode = $state(false);
  const formMode = $derived(firstLaunch && !changedMode ? 'register' : mode);
  const choosingPassword = $derived(formMode === 'register' || formMode === 'link');
  const privacyPage = isBundledAndroid ? 'https://sailxx-apps.github.io/Okto/privacy.html' : './privacy.html';
  const keyboardIssue = $derived(choosingPassword && newPasswordIssue(password) === 'keyboard');

  function switchTo(next: Mode) {
    mode = next;
    changedMode = true;
    password = '';
    showPassword = false;
    message = '';
  }

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (busy) return;
    busy = true;
    message = '';
    const action = formMode;
    if (choosingPassword && newPasswordIssue(password)) {
      message = ru ? 'Проверьте длину и раскладку нового пароля.' : 'Check the length and keyboard layout of your new password.';
      busy = false;
      return;
    }
    try {
      if (action === 'reset') {
        await sync.resetPassword(email.trim());
        message = ru ? 'Если аккаунт существует, придёт письмо для сброса пароля.' : 'If an account exists, you’ll receive a reset email.';
      } else {
        const result = await sync.emailAuth(action, email.trim(), password);
        switchTo('login');
        if (!result.widgetReady) message = ru ? 'Вход выполнен. Чтобы подключить виджет, попробуйте войти снова.' : 'You’re signed in. To connect the widget, try signing in again.';
        else if (!result.verificationSent) message = ru ? 'Аккаунт создан. Запросите письмо повторно.' : 'Account created. Request another verification email.';
        else if (action === 'register') message = ru ? 'Проверьте почту для подтверждения адреса.' : 'Check your inbox to verify your email.';
        else if (action === 'link') message = ru ? 'Теперь можно входить по email и паролю.' : 'You can now sign in with email and password.';
      }
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === 'auth/weak-password' || code === 'auth/password-does-not-meet-requirements') {
        message = ru ? 'Пароль не соответствует требованиям. Попробуйте более длинный пароль.' : 'The password doesn’t meet the requirements. Try a longer password.';
      } else if (code === 'auth/invalid-credential' && action === 'login') {
        message = ru ? 'Не удалось войти. Проверьте email и пароль.' : 'Could not sign in. Check your email and password.';
      } else {
        message = ru ? 'Не удалось выполнить запрос. Попробуйте ещё раз.' : 'Could not complete the request. Try again.';
      }
    } finally { busy = false; }
  }

  async function resetSignedInPassword() {
    if (busy || !sync.user?.email) return;
    busy = true;
    try {
      await sync.resetPassword(sync.user.email);
      message = ru ? 'Письмо для сброса пароля отправлено на email аккаунта.' : 'A reset email was sent to your account address.';
    } catch { message = ru ? 'Не удалось отправить письмо. Попробуйте чуть позже.' : 'Could not send the reset email. Try again shortly.'; }
    finally { busy = false; }
  }

  async function verify(action: 'send' | 'refresh') {
    if (busy) return;
    busy = true;
    try {
      const verified = await sync.verifyEmail(action);
      message = action === 'send' ? (ru ? 'Письмо отправлено.' : 'Email sent.')
        : verified ? (ru ? 'Адрес подтверждён.' : 'Email verified.') : (ru ? 'Адрес пока не подтверждён.' : 'Email is still unverified.');
    } catch { message = ru ? 'Повторите попытку чуть позже.' : 'Try again in a moment.'; }
    finally { busy = false; }
  }

  const status = $derived(
    !sync.authReady ? store.t('checkingAccount')
      : sync.state === 'off' ? store.t('syncOff')
      : sync.state === 'signed-out' ? store.t('syncSignedOut')
      : sync.state === 'syncing' ? store.t('syncing')
      : sync.state === 'offline' ? store.t('offline')
      : sync.state === 'error' ? store.t('syncError')
      : store.t('synced'),
  );
</script>

<div class="account">
  {#if sync.user && formMode !== 'link'}
    <div class="acct">
      <div class="who">
        <b>{sync.user.name || sync.user.email}</b>
        <span class="state" data-state={sync.state}><Icon name="sync" size={15} />{status}</span>
      </div>
      <button class="text-btn" type="button" disabled={busy} onclick={() => { switchTo('login'); void sync.signOut(); }}>{store.t('signOut')}</button>
    </div>
    {#if sync.user.hasPassword}
      <button class="text-btn" type="button" disabled={busy} onclick={resetSignedInPassword}>{ru ? 'Сбросить пароль' : 'Reset password'}</button>
    {/if}
    {#if !sync.user.hasPassword && sync.user.verified}
      <button class="line-btn" type="button" disabled={busy} onclick={() => switchTo('link')}>{ru ? 'Добавить пароль к аккаунту' : 'Add a password to this account'}</button>
    {/if}
    {#if !sync.user.verified}
      <p class="sub">{ru ? 'Подтвердите адрес электронной почты.' : 'Verify your email address.'}</p>
      <div class="actions">
        <button class="text-btn" type="button" disabled={busy} onclick={() => verify('send')}>{ru ? 'Отправить письмо' : 'Send email'}</button>
        <button class="text-btn" type="button" disabled={busy} onclick={() => verify('refresh')}>{ru ? 'Проверить подтверждение' : 'Check verification'}</button>
      </div>
    {/if}
    <details>
      <summary>Telegram</summary>
      <p class="sub">{ru ? 'Откройте @okto_planner_bot, нажмите «Подключение» и введите полученный в своём чате код. Это откроет боту доступ к вашим задачам и заметкам.' : 'Open @okto_planner_bot, tap Connect and enter the code from your chat. This grants access to your tasks and notes.'}</p>
      <form onsubmit={(event) => { event.preventDefault(); if (!telegramBusy) void telegramLink(telegramCode); }}>
        <label class="field">{ru ? 'Код из Telegram' : 'Telegram code'}<input bind:value={telegramCode} required pattern={"[a-fA-F0-9]{32}"} maxlength="32" autocomplete="off" spellcheck="false" /></label>
        <div class="actions">
          <button type="submit" class="line-btn" disabled={telegramBusy}>{ru ? 'Подключить Telegram' : 'Connect Telegram'}</button>
          <button type="button" class="text-btn" disabled={telegramBusy} onclick={() => telegramLink(null)}>{ru ? 'Отключить Telegram' : 'Disconnect Telegram'}</button>
        </div>
      </form>
      {#if telegramMessage}<p role="status">{telegramMessage}</p>{/if}
    </details>
  {:else if sync.authReady && sync.state !== 'off'}
    <p class="sub">{formMode === 'link' ? (ru ? 'Пароль добавится к текущему аккаунту. Данные останутся в нём.' : 'The password will be added to your current account, keeping your data there.') : status}</p>
    <form onsubmit={submit}>
      <label class="field">Email
        {#if formMode === 'link'}<input type="email" autocomplete="username" value={sync.user?.email} readonly />
        {:else}<input type="email" autocomplete="username" required bind:value={email} />{/if}
      </label>
      {#if formMode !== 'reset'}
        <label class="field">{ru ? 'Пароль' : 'Password'}
          <input type={showPassword ? 'text' : 'password'} autocomplete={formMode === 'login' ? 'current-password' : 'new-password'}
            autocapitalize="none" spellcheck="false" minlength={choosingPassword ? MIN_PASSWORD_LENGTH : undefined}
            aria-invalid={keyboardIssue ? 'true' : undefined} required bind:value={password} />
        </label>
        <button class="text-btn reveal" type="button" aria-pressed={showPassword} onclick={() => (showPassword = !showPassword)}>
          {showPassword ? (ru ? 'Скрыть пароль' : 'Hide password') : (ru ? 'Показать пароль' : 'Show password')}
        </button>
        {#if choosingPassword}
          <p class="password-hint">{ru ? 'Минимум 15 символов. Используйте английскую раскладку. Можно использовать пробелы, цифры и знаки.' : 'Use at least 15 characters on an English keyboard layout. Spaces, numbers, and symbols are allowed.'}</p>
          {#if keyboardIssue}<p class="password-hint" role="status">{ru ? 'Проверьте раскладку: в новом пароле есть символы вне английской клавиатуры.' : 'Check your layout: the new password contains characters outside the English keyboard.'}</p>{/if}
        {/if}
      {/if}
      <button class="solid-btn" type="submit" disabled={busy || sync.signingIn || keyboardIssue}>
        {busy ? (ru ? 'Подождите…' : 'Please wait…') : formMode === 'reset' ? (ru ? 'Отправить письмо' : 'Send reset email') : formMode === 'link' ? (ru ? 'Сохранить пароль' : 'Save password') : formMode === 'register' ? (ru ? 'Создать аккаунт' : 'Create account') : (ru ? 'Войти' : 'Sign in')}
      </button>
    </form>
    <div class="actions">
      {#if formMode === 'login'}
        <button class="text-btn" type="button" disabled={busy} onclick={() => switchTo('register')}>{ru ? 'Создать аккаунт' : 'Create account'}</button>
        <button class="text-btn" type="button" disabled={busy} onclick={() => switchTo('reset')}>{ru ? 'Забыли пароль?' : 'Forgot password?'}</button>
      {:else}
        <button class="text-btn" type="button" disabled={busy} onclick={() => switchTo('login')}>{formMode === 'link' ? (ru ? 'Отмена' : 'Cancel') : (ru ? 'Вернуться ко входу' : 'Back to sign-in')}</button>
      {/if}
    </div>
    {#if !sync.user && formMode === 'login'}
      <details>
        <summary>{ru ? 'Раньше входили через Google?' : 'Previously used Google?'}</summary>
        <p>{ru ? 'Войдите как раньше, затем добавьте пароль, чтобы сохранить доступ к данным.' : 'Sign in as before, then add a password to keep access to your data.'}</p>
        {#if trayMigration}
          <a class="line-btn tray-migration" href={location.href} target="_blank" rel="noopener noreferrer">{store.t('signInBrowser')}</a>
        {:else}
          <button class="line-btn" type="button" disabled={busy || sync.signingIn} onclick={() => sync.signIn()}>{sync.signingIn ? store.t('signingIn') : store.t('signIn')}</button>
        {/if}
      </details>
    {/if}
  {:else}
    <p class="sub">{status}</p>
  {/if}
  {#if message}<p role="status">{message}</p>{/if}
  <a class="privacy" href={privacyPage + (ru ? '#ru' : '#en')} target={isBundledAndroid ? '_self' : '_blank'} rel="noopener noreferrer">{ru ? 'Политика конфиденциальности' : 'Privacy policy'}</a>
</div>

<style>
  .acct { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: 52px; }
  .who { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
  .who b { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .state { display: inline-flex; align-items: center; gap: 6px; color: var(--muted); font-size: 14px; font-weight: 500; }
  .state[data-state='synced'] { color: #30a46c; }
  .state[data-state='error'] { color: var(--red); }
  form, label { display: grid; gap: 6px; }
  form { gap: 12px; }
  .reveal { justify-self: start; }
  .password-hint { margin: 0; color: var(--muted); font-size: 13px; }
  .field { display: grid; margin: 0; }
  .tray-migration { display: inline-flex; align-items: center; }
  .actions { display: flex; flex-wrap: wrap; gap: 4px 12px; margin: 8px 0; }
  .sub { margin-top: 0; }
  details, .privacy { font-size: 14px; }
  summary { cursor: pointer; }
  .privacy { display: inline-block; margin-top: 12px; color: var(--muted); text-decoration: underline; }
</style>
