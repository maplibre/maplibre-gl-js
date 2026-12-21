import {test} from 'vitest';
import {LngLat} from '../lng_lat.ts';
import {coveringTiles, createSharedCoveringTiles} from './covering_tiles.ts';
import {createCameraViewState} from '../../store/camera_view_state.ts';
import {createCameraContext, type CameraProjectionKind} from '../../camera/camera_context.ts';
import {projectCamera} from '../../camera/project_camera.ts';
import {resize, setCenter, setMaxPitch, setPitch, setZoom} from '../../camera/camera_updates.ts';

function coverWithPitch(projection: CameraProjectionKind, pitch: number): void {
    const context = createCameraContext({projection});
    let view = createCameraViewState();
    view = setCenter(view, context, new LngLat(0, 0));
    view = setZoom(view, context, 4);
    view = resize(view, context, 4096, 4096, true);
    view = setMaxPitch(view, pitch);
    view = setPitch(view, pitch);

    for (let i = 0; i < 40; i++) {
        view = setCenter(view, context, new LngLat(i * 0.2, 0));
        coveringTiles(projectCamera(view, context), context.worldCoordinateHelper, {
            tileSize: 256,
        });
    }
}

/** Covers the screen for each of `sourceCount` sources with the same options, as a style with that many GeoJSON sources does when it updates them. */
function coverForSources(sourceCount: number): void {
    const context = createCameraContext({projection: 'mercator'});
    let view = createCameraViewState();
    view = setZoom(view, context, 14);
    view = resize(view, context, 4096, 4096, true);
    view = setMaxPitch(view, 60);
    view = setPitch(view, 60);

    for (let i = 0; i < 40; i++) {
        view = setCenter(view, context, new LngLat(i * 0.0002, 0));
        const sharedCoveringTiles = createSharedCoveringTiles(projectCamera(view, context), context.worldCoordinateHelper);
        for (let source = 0; source < sourceCount; source++) {
            sharedCoveringTiles({tileSize: 512, minzoom: 0, maxzoom: 18, reparseOverscaled: true});
        }
    }
}

test('coveringTiles', async ({bench}) => {
    await bench.compare(
        bench('mercator', () => {
            coverWithPitch('mercator', 0);
        }),
        bench('mercator pitched', () => {
            coverWithPitch('mercator', 60);
        }),
        bench('globe', () => {
            coverWithPitch('globe', 0);
        }),
        bench('globe pitched', () => {
            coverWithPitch('globe', 60);
        }),
        bench('mercator pitched, 12 sources sharing their tiles', () => {
            coverForSources(12);
        }),
    );
});
