import { createApp } from './bootstrap';
import { cfg } from './config';
createApp().then(app => app.listen(cfg.PORT, () => console.log(`API listening on :${cfg.PORT}`)));
