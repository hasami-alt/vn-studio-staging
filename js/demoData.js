// Clean blank starter workspace (no pre-invented characters or story).

export const STARTER_FILES = [
  {
    path: '00_Meta/concept.md',
    content: `---
title: Концепт проекта
group: Мета
status: idea
---

# Название проекта

## Идея в двух предложениях


## Жанр и настроение


## Главная тема / вопрос


## Заметки
`
  },
  {
    path: '00_Meta/variables.md',
    content: `---
title: Переменные и флаги
group: Мета
status: idea
---

# Переменные и флаги

| Имя | Тип | Старт | Где меняется | На что влияет |
| :--- | :--- | :--- | :--- | :--- |
`
  },
  {
    path: '03_Script/start/start.md',
    content: `---
id: start
title: Начало
group: Старт
status: draft
entry: true
ending: false
---

[Фон: ]

`
  }
];
