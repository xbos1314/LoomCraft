import { createApp } from 'vue';
import App from './App.vue';
import './styles/theme.css';
import { applyTheme, sessionStore } from './stores/session';

applyTheme(sessionStore.theme);
createApp(App).mount('#app');
