import type {mat4, vec2} from 'gl-matrix';
import type {ProjectedCamera} from '../../camera/projected_camera.ts';

export type SymbolIconUniformValues = {
    'u_is_size_zoom_constant': number;
    'u_is_size_feature_constant': number;
    'u_size_t': number;
    'u_size': number;
    'u_rotate_symbol': number;
    'u_label_plane_matrix': mat4;
    'u_coord_matrix': mat4;
    'u_is_text': number;
    'u_pitch_with_map': number;
    'u_is_along_line': number;
    'u_is_variable_anchor': number;
    'u_texsize': vec2;
    'u_texture': number;
    'u_translation': vec2;
    'u_pitched_scale': number;
    'u_is_offset': number;
    'u_height_anchor_ground': number;
};

export type SymbolSDFUniformValues = {
    'u_is_size_zoom_constant': number;
    'u_is_size_feature_constant': number;
    'u_size_t': number;
    'u_size': number;
    'u_rotate_symbol': number;
    'u_label_plane_matrix': mat4;
    'u_coord_matrix': mat4;
    'u_is_text': number;
    'u_pitch_with_map': number;
    'u_is_along_line': number;
    'u_is_variable_anchor': number;
    'u_texsize': vec2;
    'u_texture': number;
    'u_gamma_scale': number;
    'u_is_halo': number;
    'u_is_plain': number;
    'u_translation': vec2;
    'u_pitched_scale': number;
    'u_is_offset': number;
    'u_height_anchor_ground': number;
};

export type SymbolTextAndIconUniformValues = {
    'u_is_size_zoom_constant': number;
    'u_is_size_feature_constant': number;
    'u_size_t': number;
    'u_size': number;
    'u_rotate_symbol': number;
    'u_label_plane_matrix': mat4;
    'u_coord_matrix': mat4;
    'u_is_text': number;
    'u_pitch_with_map': number;
    'u_is_along_line': number;
    'u_is_variable_anchor': number;
    'u_texsize': vec2;
    'u_texsize_icon': vec2;
    'u_texture': number;
    'u_texture_icon': number;
    'u_gamma_scale': number;
    'u_is_halo': number;
    'u_is_plain': number;
    'u_translation': vec2;
    'u_pitched_scale': number;
    'u_is_offset': number;
    'u_height_anchor_ground': number;
};

const symbolIconUniformValues = (
    functionType: string,
    size: {
        uSizeT: number;
        uSize: number;
    },
    rotateInShader: boolean,
    pitchWithMap: boolean,
    isAlongLine: boolean,
    isVariableAnchor: boolean,
    labelPlaneMatrix: mat4,
    glCoordMatrix: mat4,
    translation: [number, number],
    isText: boolean,
    texSize: [number, number],
    pitchedScale: number,
    isOffset: boolean,
    heightAnchorGround: boolean
): SymbolIconUniformValues => {
    return {
        'u_is_size_zoom_constant': +(functionType === 'constant' || functionType === 'source'),
        'u_is_size_feature_constant': +(functionType === 'constant' || functionType === 'camera'),
        'u_size_t': size ? size.uSizeT : 0,
        'u_size': size ? size.uSize : 0,
        'u_rotate_symbol': +rotateInShader,
        'u_label_plane_matrix': labelPlaneMatrix,
        'u_coord_matrix': glCoordMatrix,
        'u_is_text': +isText,
        'u_pitch_with_map': +pitchWithMap,
        'u_is_along_line': +isAlongLine,
        'u_is_variable_anchor': +isVariableAnchor,
        'u_texsize': texSize,
        'u_texture': 0,
        'u_translation': translation,
        'u_pitched_scale': pitchedScale,
        'u_is_offset': +isOffset,
        'u_height_anchor_ground': +heightAnchorGround,
    };
};

const symbolSDFUniformValues = (
    functionType: string,
    size: {
        uSizeT: number;
        uSize: number;
    },
    rotateInShader: boolean,
    pitchWithMap: boolean,
    isAlongLine: boolean,
    isVariableAnchor: boolean,
    projectedCamera: ProjectedCamera,
    labelPlaneMatrix: mat4,
    glCoordMatrix: mat4,
    translation: [number, number],
    isText: boolean,
    texSize: [number, number],
    isHalo: boolean,
    pitchedScale: number,
    isOffset: boolean,
    heightAnchorGround: boolean
): SymbolSDFUniformValues => {
    return {
        ...symbolIconUniformValues(functionType, size,
            rotateInShader, pitchWithMap, isAlongLine, isVariableAnchor, labelPlaneMatrix,
            glCoordMatrix, translation, isText, texSize, pitchedScale, isOffset, heightAnchorGround),
        'u_gamma_scale': (pitchWithMap ? Math.cos(projectedCamera.pitch * Math.PI / 180.0) * projectedCamera.cameraToCenterDistance : 1),
        'u_is_halo': isHalo ? 1 : 0,
        'u_is_plain': 1
    };
};

const symbolTextAndIconUniformValues = (
    functionType: string,
    size: {
        uSizeT: number;
        uSize: number;
    },
    rotateInShader: boolean,
    pitchWithMap: boolean,
    isAlongLine: boolean,
    isVariableAnchor: boolean,
    projectedCamera: ProjectedCamera,
    labelPlaneMatrix: mat4,
    glCoordMatrix: mat4,
    translation: [number, number],
    texSizeSDF: [number, number],
    texSizeIcon: [number, number],
    isHalo: boolean,
    pitchedScale: number,
    isOffset: boolean,
    heightAnchorGround: boolean
): SymbolTextAndIconUniformValues => {
    return {
        ...symbolSDFUniformValues(functionType, size,
            rotateInShader, pitchWithMap, isAlongLine, isVariableAnchor, projectedCamera, labelPlaneMatrix,
            glCoordMatrix, translation, true, texSizeSDF, isHalo, pitchedScale, isOffset, heightAnchorGround),
        'u_texsize_icon': texSizeIcon,
        'u_texture_icon': 1
    };
};

export {symbolIconUniformValues, symbolSDFUniformValues, symbolTextAndIconUniformValues};
