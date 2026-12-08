<script lang="ts">
  import Icon from './Icon.svelte';
  import { store } from '../lib/store.svelte';
  import { sync } from '../lib/sync.svelte';

  let { firstLaunch = false, trayMigration = false }: { firstLaunch?: boolean; trayMigration?: boolean } = $props();
  type Mode = 'login' | 'register' | 'reset' | 'link';
  let mode = $state<Mode>('login');
  let email = $state('');
  let password = $state('');
  let busy = $state(false);
  let message = $state('');
  const ru = $derived(store.lang === 'ru');
  let changedMode = $state(false);
  const formMode = $derived(firstLaunch && !changedMode ? 'register' : mode);

  function switchTo(next: Mode) {
    mode = next;
    changedMode = true;
    password = '';
    message = '';
  }

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (busy) return;
    busy = true;
    message = '';
    const action = formMode;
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
  {:else if sync.authReady && sync.state !== 'off'}
    <p class="sub">{formMode === 'link' ? (ru ? 'Пароль добавится к текущему аккаунту. Данные останутся в нём.' : 'The password will be added to your current account, keeping your data there.') : status}</p>
    <form onsubmit={submit}>
      <label class="field">Email
        {#if formMode === 'link'}<input type="email" autocomplete="username" value={sync.user?.email} readonly />
        {:else}<input type="email" autocomplete="username" required bind:value={email} />{/if}
      </label>
      {#if formMode !== 'reset'}
        <label class="field">{ru ? 'Пароль' : 'Password'}<input type="password" autocomplete={formMode === 'login' ? 'current-password' : 'new-password'} minlength={formMode === 'login' ? undefined : 8} required bind:value={password} /></label>
      {/if}
      <button class="solid-btn" type="submit" disabled={busy || sync.signingIn}>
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
  <a class="privacy" href="https://github.com/sailxx-apps/Okto/blob/main/PRIVACY.md" target="_blank" rel="noopener noreferrer">{ru ? 'Политика конфиденциальности' : 'Privacy policy'}</a>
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
  .field { display: grid; margin: 0; }
  .tray-migration { display: inline-flex; align-items: center; }
  .actions { display: flex; flex-wrap: wrap; gap: 4px 12px; margin: 8px 0; }
  .sub { margin-top: 0; }
  details, .privacy { font-size: 14px; }
  summary { cursor: pointer; }
  .privacy { display: inline-block; margin-top: 12px; color: var(--muted); text-decoration: underline; }
</style>
