import { waitForEvenAppBridge, OsEventTypeList, type EvenHubEvent } from "@evenrealities/even_hub_sdk";
import spotifyPresenter from './spotifyPresenter';

const PLAYBACK_BUTTONS = {
    previous: '◁◁',
    playPause: '▷ll',
    next: '▷▷',
} as const;

const BUTTONS_CONTAINER_ID = 2;

export async function handleEvenHubEvent(
    event: EvenHubEvent,
    bridge?: { shutDownPageContainer: (exitMode?: number) => Promise<boolean> },
): Promise<void> {
    const listEvent = event.listEvent;
    const sysEvent = event.sysEvent;
    const menuItemClickEvent = event.menuItemClickEvent;

    const isButtonsList = listEvent
        && (listEvent.containerName === 'buttons'
            || (!listEvent.containerName && listEvent.containerID === BUTTONS_CONTAINER_ID));

    if (isButtonsList && spotifyPresenter.supportsPlaybackControl() && spotifyPresenter.enablePlaybackControls) {
        const buttonName = listEvent.currentSelectItemName?.trim();
        // Protobuf omits zero values, so index 0 (the previous-track button) arrives as undefined.
        const itemIndex = listEvent.currentSelectItemIndex ?? 0;
        console.log(`${itemIndex} ${buttonName ?? ''}`);

        // SDK versions have reported both zero- and one-based indexes. Prefer
        // the stable item name and keep the index fallback for older firmware.
        switch (buttonName) {
            case PLAYBACK_BUTTONS.previous:
                spotifyPresenter.song_back();
                break;
            case PLAYBACK_BUTTONS.playPause:
                spotifyPresenter.song_pauseplay();
                break;
            case PLAYBACK_BUTTONS.next:
                spotifyPresenter.song_forward();
                break;
            default:
                switch (itemIndex) {
                    case 0:
                    case 3:
                        spotifyPresenter.song_back();
                        break;
                    case 1:
                        spotifyPresenter.song_pauseplay();
                        break;
                    case 2:
                        spotifyPresenter.song_forward();
                        break;
                }
        }
    }

    if (menuItemClickEvent && menuItemClickEvent.itemID) { // Tapping on menu item
        console.log('Menu item clicked:', menuItemClickEvent.itemID);
        if (menuItemClickEvent.itemID === 1) {
            await spotifyPresenter.toggleMiniMode();
        } else if (menuItemClickEvent.itemID === 2) {
            await spotifyPresenter.toggleMiniMode();
        } else if (menuItemClickEvent.itemID === 3) {
            await spotifyPresenter.togglePlaybackControls();
        }
    }

    if (sysEvent) { // Tapping on system event (double tap)
        if (sysEvent.eventType == OsEventTypeList.DOUBLE_CLICK_EVENT) {
            console.log('double tap event, shutting down app');
            if (bridge && await bridge.shutDownPageContainer(1)) {
                console.log("successfull shutdown");
            } else {
                console.log("failed shutdown");
            }
        }
    }
}

export async function eventHandler() {
    const bridge = await waitForEvenAppBridge();

    const unsubscribe = bridge.onEvenHubEvent(async (event) => {
        await handleEvenHubEvent(event, bridge);
    });

    // Return unsubscribe in case we need to stop listening later
    return unsubscribe;
}
