import spotifyPresenter from './presenter/spotifyPresenter';
import { eventHandler } from './presenter/eventPresenter';
import { enableMobileConsole } from './Scripts/debugConsole';
import { fetchLyrics } from './model/lyricsModel';
import pollingPresenter from './presenter/pollingPresenter';
import viewPresenter from './presenter/viewPresenter';
import playbackOffsetModel from './model/playbackOffsetModel';
import widgetSyncPresenter from './presenter/widgetSyncPresenter';

async function main() {
    // enableMobileConsole();
    console.log("App starting...");

    viewPresenter.initListeners();

    await playbackOffsetModel.init();
    await spotifyPresenter.initActiveSource();

    void widgetSyncPresenter.initialize().catch(error => {
        console.error('[WidgetSync] Initialization failed:', error);
    });

    pollingPresenter.startPolling();

    eventHandler();

    const currentSong = await spotifyPresenter.fetchCurrentSong();
    await fetchLyrics(currentSong);
}

main();
