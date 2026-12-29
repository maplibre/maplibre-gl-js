import {fillExtrusionUniforms, fillExtrusionPatternUniforms, type FillExtrusionUniformsType, type FillExtrusionPatternUniformsType} from './fill_extrusion_program.ts';
import {fillPatternUniforms, fillOutlineUniforms, fillOutlinePatternUniforms, fillUniforms, type FillUniformsType, type FillPatternUniformsType, type FillOutlineUniformsType, type FillOutlinePatternUniformsType} from './fill_program.ts';
import {circleUniforms, type CircleUniformsType} from './circle_program.ts';
import {depthUniforms, type DepthUniformsType} from './depth_program.ts';
import {debugUniforms, type DebugUniformsType} from './debug_program.ts';
import {heatmapPointUniforms, heatmapTextureUniforms, heatmapLineUniforms, heatmapFillUniforms, heatmapBlurUniforms, heatmapAreaUniforms, heatmapScaleUniforms, type HeatmapPointUniformsType, type HeatmapTextureUniformsType, type HeatmapLineUniformsType, type HeatmapFillUniformsType, type HeatmapBlurUniformsType, type HeatmapAreaUniformsType, type HeatmapScaleUniformsType} from './heatmap_program.ts';
import {hillshadeUniforms, hillshadePrepareUniforms, type HillshadeUniformsType, type HillshadePrepareUniformsType} from './hillshade_program.ts';
import {colorReliefUniforms, type ColorReliefUniformsType} from './color_relief_program.ts';
import {lineUniforms, lineGradientUniforms, linePatternUniforms, lineSDFUniforms, lineGradientSDFUniforms, type LineUniformsType, type LineGradientUniformsType, type LinePatternUniformsType, type LineSDFUniformsType, type LineGradientSDFUniformsType} from './line_program.ts';
import {layerCompositeUniforms, type LayerCompositeUniformsType} from './layer_composite_program.ts';
import {rasterUniforms, type RasterUniformsType} from './raster_program.ts';
import {symbolIconUniforms, symbolSDFUniforms, symbolTextAndIconUniforms, type SymbolIconUniformsType, type SymbolSDFUniformsType, type symbolTextAndIconUniformsType} from './symbol_program.ts';
import {backgroundUniforms, backgroundPatternUniforms, type BackgroundUniformsType, type BackgroundPatternUniformsType} from './background_program.ts';
import {terrainUniforms, terrainDepthUniforms, terrainHeightUniforms, type TerrainUniformsType, type TerrainDepthUniformsType, type TerrainHeightUniformsType} from './terrain_program.ts';
import {atmosphereUniforms, type atmosphereUniformsType} from './atmosphere_program.ts';
import {skyUniforms, type SkyUniformsType} from './sky_program.ts';
import {fogUniforms, type FogUniformsType} from './fog_program.ts';

import type {WebGL2Context} from '../context.ts';
import type {UniformLocations} from '../uniform_binding.ts';

type EmptyUniforms = Record<string, never>;

const emptyUniforms = (_: WebGL2Context, __: UniformLocations): EmptyUniforms => ({});

export const programUniforms: {
    fillExtrusion: (context: WebGL2Context, locations: UniformLocations) => FillExtrusionUniformsType;
    fillExtrusionPattern: (context: WebGL2Context, locations: UniformLocations) => FillExtrusionPatternUniformsType;
    fill: (context: WebGL2Context, locations: UniformLocations) => FillUniformsType;
    fillPattern: (context: WebGL2Context, locations: UniformLocations) => FillPatternUniformsType;
    fillOutline: (context: WebGL2Context, locations: UniformLocations) => FillOutlineUniformsType;
    fillOutlinePattern: (context: WebGL2Context, locations: UniformLocations) => FillOutlinePatternUniformsType;
    circle: (context: WebGL2Context, locations: UniformLocations) => CircleUniformsType;
    collisionBox: (context: WebGL2Context, locations: UniformLocations) => EmptyUniforms;
    collisionCircle: (context: WebGL2Context, locations: UniformLocations) => EmptyUniforms;
    debug: (context: WebGL2Context, locations: UniformLocations) => DebugUniformsType;
    depth: (context: WebGL2Context, locations: UniformLocations) => DepthUniformsType;
    clippingMask: (context: WebGL2Context, locations: UniformLocations) => EmptyUniforms;
    heatmapPoint: (context: WebGL2Context, locations: UniformLocations) => HeatmapPointUniformsType;
    heatmapTexture: (context: WebGL2Context, locations: UniformLocations) => HeatmapTextureUniformsType;
    heatmapLine: (context: WebGL2Context, locations: UniformLocations) => HeatmapLineUniformsType;
    heatmapFill: (context: WebGL2Context, locations: UniformLocations) => HeatmapFillUniformsType;
    heatmapBlur: (context: WebGL2Context, locations: UniformLocations) => HeatmapBlurUniformsType;
    heatmapArea: (context: WebGL2Context, locations: UniformLocations) => HeatmapAreaUniformsType;
    heatmapScale: (context: WebGL2Context, locations: UniformLocations) => HeatmapScaleUniformsType;
    hillshade: (context: WebGL2Context, locations: UniformLocations) => HillshadeUniformsType;
    hillshadePrepare: (context: WebGL2Context, locations: UniformLocations) => HillshadePrepareUniformsType;
    colorRelief: (context: WebGL2Context, locations: UniformLocations) => ColorReliefUniformsType;
    line: (context: WebGL2Context, locations: UniformLocations) => LineUniformsType;
    lineGradient: (context: WebGL2Context, locations: UniformLocations) => LineGradientUniformsType;
    linePattern: (context: WebGL2Context, locations: UniformLocations) => LinePatternUniformsType;
    lineSDF: (context: WebGL2Context, locations: UniformLocations) => LineSDFUniformsType;
    lineGradientSDF: (context: WebGL2Context, locations: UniformLocations) => LineGradientSDFUniformsType;
    layerComposite: (context: WebGL2Context, locations: UniformLocations) => LayerCompositeUniformsType;
    raster: (context: WebGL2Context, locations: UniformLocations) => RasterUniformsType;
    symbolIcon: (context: WebGL2Context, locations: UniformLocations) => SymbolIconUniformsType;
    symbolSDF: (context: WebGL2Context, locations: UniformLocations) => SymbolSDFUniformsType;
    symbolTextAndIcon: (context: WebGL2Context, locations: UniformLocations) => symbolTextAndIconUniformsType;
    background: (context: WebGL2Context, locations: UniformLocations) => BackgroundUniformsType;
    backgroundPattern: (context: WebGL2Context, locations: UniformLocations) => BackgroundPatternUniformsType;
    terrain: (context: WebGL2Context, locations: UniformLocations) => TerrainUniformsType;
    terrainDepth: (context: WebGL2Context, locations: UniformLocations) => TerrainDepthUniformsType;
    terrainHeight: (context: WebGL2Context, locations: UniformLocations) => TerrainHeightUniformsType;
    atmosphere: (context: WebGL2Context, locations: UniformLocations) => atmosphereUniformsType;
    sky: (context: WebGL2Context, locations: UniformLocations) => SkyUniformsType;
    fog: (context: WebGL2Context, locations: UniformLocations) => FogUniformsType;
} = {
    fillExtrusion: fillExtrusionUniforms,
    fillExtrusionPattern: fillExtrusionPatternUniforms,
    fill: fillUniforms,
    fillPattern: fillPatternUniforms,
    fillOutline: fillOutlineUniforms,
    fillOutlinePattern: fillOutlinePatternUniforms,
    circle: circleUniforms,
    collisionBox: emptyUniforms,
    collisionCircle: emptyUniforms,
    debug: debugUniforms,
    depth: depthUniforms,
    clippingMask: emptyUniforms,
    heatmapPoint: heatmapPointUniforms,
    heatmapTexture: heatmapTextureUniforms,
    heatmapLine: heatmapLineUniforms,
    heatmapFill: heatmapFillUniforms,
    heatmapBlur: heatmapBlurUniforms,
    heatmapArea: heatmapAreaUniforms,
    heatmapScale: heatmapScaleUniforms,
    hillshade: hillshadeUniforms,
    hillshadePrepare: hillshadePrepareUniforms,
    colorRelief: colorReliefUniforms,
    line: lineUniforms,
    lineGradient: lineGradientUniforms,
    linePattern: linePatternUniforms,
    lineSDF: lineSDFUniforms,
    lineGradientSDF: lineGradientSDFUniforms,
    layerComposite: layerCompositeUniforms,
    raster: rasterUniforms,
    symbolIcon: symbolIconUniforms,
    symbolSDF: symbolSDFUniforms,
    symbolTextAndIcon: symbolTextAndIconUniforms,
    background: backgroundUniforms,
    backgroundPattern: backgroundPatternUniforms,
    terrain: terrainUniforms,
    terrainDepth: terrainDepthUniforms,
    terrainHeight: terrainHeightUniforms,
    atmosphere: atmosphereUniforms,
    sky: skyUniforms,
    fog: fogUniforms
};
