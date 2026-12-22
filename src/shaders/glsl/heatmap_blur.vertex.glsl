uniform highp vec2 u_image_share;
uniform highp vec2 u_screen_share;

layout(location = 0) in vec2 a_pos;

// Where the pixel is in the texture that is read, and on the screen, both from 0 to 1. The textures
// have a margin around the screen, so past its edges `v_screen_pos` runs on below 0 and above 1.
out highp vec2 v_pos;
out highp vec2 v_screen_pos;

void main() {
    gl_Position = vec4(a_pos * 2.0 - 1.0, 0.0, 1.0);
    v_pos = (a_pos - 0.5) * u_image_share + 0.5;
    v_screen_pos = (a_pos - 0.5) * u_screen_share + 0.5;
}
