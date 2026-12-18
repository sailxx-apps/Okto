const english = new Map([
  ["Задачи","Tasks"],
  ["Заметки","Notes"],
  ["Подключение","Connect"],
  ["Назад","Back"],
  ["Главное меню","Main menu"],
  ["Без названия","Untitled"],
  ["Добавить","Add"],
  ["Задач пока нет.","No tasks yet."],
  ["Заметок пока нет.","No notes yet."],
  ["Запись не найдена.","Record not found."],
  ["Изменить название","Edit title"],
  ["Изменить текст","Edit note"],
  ["Вернуть в работу","Reopen"],
  ["Выполнено","Mark complete"],
  ["Удалить","Delete"],
  ["Удалено.","Deleted."],
  ["Сохранено.","Saved."],
  ["Okto — задачи и заметки.","Okto — tasks and notes."],
  ["Выберите действие.","Choose an action."],
  ["Добавлено.","Added."],
  ["Куда сохранить текст?","Where should this text be saved?"],
  ["В задачи","As tasks"],
  ["В заметки","As a note"],
  ["Отмена","Cancel"],
  ["Текст больше не ожидает сохранения.","This text is no longer waiting to be saved."],
  ["Текст слишком длинный или пустой. Попробуйте ещё раз; /cancel — отмена.","The text is empty or too long. Try again, or send /cancel."],
  ["Сначала подключите аккаунт Okto. Пароль в чат отправлять не нужно.","Connect your Okto account first. Keep your password out of the chat."],
  ["Okto уже подключён. Отключить Telegram можно в настройках аккаунта Okto.","Okto is already connected. You can disconnect Telegram in your Okto account settings."],
  ["Подключение аккаунта пока недоступно.","Account linking is currently unavailable."],
  ["Скопируйте этот код в Okto → Аккаунт → Telegram. Он действует 10 минут.","Enter this code in Okto → Account → Telegram. It expires in 10 minutes."],
  ["Проверить подключение","Check connection"],
  ["Аккаунт Okto подключён.","Your Okto account is connected."],
  ["В Okto ещё не подтверждено подключение.","The connection is awaiting confirmation in Okto."],
  ["Отправьте название. /cancel — отмена.","Send a title, or send /cancel."],
  ["Удалить эту запись?","Delete this record?"],
  ["Да, удалить","Yes, delete"],
  ["Отправьте новый текст заметки. /cancel — отмена.","Send the new note text, or send /cancel."],
  ["Отправьте новое название. /cancel — отмена.","Send the new title, or send /cancel."],
]);

export function translate(locale, text) {
  if (locale !== 'en') return text;
  const [message, suffix] = text.split('\n\n', 2);
  const translated = english.get(message);
  return translated ? (suffix ? translated + '\n\n' + suffix : translated) : text;
}
