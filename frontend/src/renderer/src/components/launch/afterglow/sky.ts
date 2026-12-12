export const HORIZON = 0.55

export const common = `
precision highp float;
uniform vec2 size, pointer;
uniform float level, density, clock, door, release, track, rush, head, direction, land;
uniform vec3 accent;
const float PI = 3.14159265;
const float TAU = 2. * PI;
const vec2 center = vec2(.5, ${1 - HORIZON});
const float line = -.136;
const vec3 gold = vec3(1.,.46,.168);
const vec3 pearl = vec3(1.,.897,.71);
const vec3 ice = vec3(.28,.62,1.);

float sat(float x) { return clamp(x,0.,1.); }
float sq(float x) { return x*x; }
float bell(float x) { return exp(-x*x); }
vec3 tint(vec3 c) {
  if (accent != vec3(0.)) return c * (.86 + .14 * accent) + accent * dot(c,vec3(.045));
  return mix(c, mix(c.gbr, c.brg, smoothstep(1.,2.,land)), .34*min(land,1.));
}

float tide(float x, float z, float t) {
  float coast = .42 + .58*smoothstep(.03,.56,abs(x));
  float tilt = .035*pointer.x*x;
  x += track * size.x / level * .72;
  float a = sin(7.*x+z*4.6+t*.97+.68*sin(x*5.1-t*.87));
  float b = sin(12.*x-z*4.1-t*1.33+1.6*cos(2.*x+z+t*.82));
  float c = sin(5.*x+z*3.7+t*.83+.8*sin(x*11.+z*3.1));
  return -.13 + coast*(.103+.118*a+.040*b+.075*c) + tilt;
}
`

export const quad = `
attribute vec2 corner;
varying vec2 uv;
void main() {
  uv = .5+.5*corner;
  gl_Position = vec4(corner,0.,1.);
}
`

export const sky = `
varying vec2 uv;
uniform sampler2D grain;

float noiseAt(vec2 p) { return texture2D(grain,p/256.).x; }
float fogAt(vec2 p) {
  float s = .54*noiseAt(p);
  p = mat2(1.7,1.23,-1.23,1.7)*p;
  s += .265*noiseAt(p);
  p = mat2(1.6,-1.43,1.43,1.6)*p;
  s += .129*noiseAt(p);
  p = mat2(1.66,1.23,-1.23,1.66)*p;
  return s+.066*noiseAt(p);
}

void main() {
  vec2 p = (uv-center)*size/level;
  float h = p.y;
  p.y += line;
  float t = clock;
  float offset = track*size.x/level;
  vec2 q = p-.03*pointer;
  q.x += .22*offset;
  vec2 wind = vec2(.19*t,-.12*t);
  vec2 dust = q*vec2(4.2,5.6);
  vec2 fog = vec2(fogAt(dust+wind),fogAt(dust-2.1*wind+17.));
  float body = fogAt(1.65*dust+fog*3.+wind);
  float cloud = (.24+1.2*body*body)*(.65+.55*fogAt(dust*6.+fog+.45*wind));
  float quiet = bell(p.x*3.6)*bell(p.y*8.);
  vec3 c = vec3(.012,.017,.044)+.011*vec3(.35,.54,1.)*cloud;
  float x = p.x+.02*pointer.x;
  float peak = tide(x,.08,t)-p.y;
  vec3 vapor = mix(vec3(.144,.165,.64),vec3(.7,.25,.3),sat(peak*2.2+body-.25));
  float mist = .45*bell((peak+.06)*8.)+.19*bell(peak*13.)+.28*bell((h-.10)*4.);
  c += vapor*cloud*mist*smoothstep(-.03,.12,h)*(1.-.8*quiet);
  float wisp = .5+.5*sin(q.x*9.+t*.8+fog.y*4.);
  c += vec3(.16,.16,.64)*body*body*bell((p.y-.15)*4.8)*(.25+.75*wisp)*(1.-quiet*.84);

  float g = abs(h);
  float spot = .45+.3*bell((x-.4*sin(t*.96))*6.)+.3*(.5+.5*sin(x*12.+t*1.3));
  float light = 1.3*bell(h*620.)+.30*exp(-g*137.)+.175*exp(-g*31.);
  c += spot*(.62+.7*cloud)*mix(gold,pearl,bell(h*510.))*light;
  float sun = bell(x*6.);
  c += vec3(1.,.34,.08)*bell(h*212.)*pow(.5+.5*cos(7.*x-2.25*t),9.);
  c += pearl*bell(h*72.)*bell((x-.55*sin(t*.91))*21.)*.66;
  c += gold*(.065+sun*.18)*exp(-g*11.)*cloud;
  c += gold*sun*bell(h*82.)*.36;
  if (rush>0.) {
    float flare = bell((p.x-head)*12.);
    float beam = bell((p.x-head)*3.);
    c += rush*pearl*(1.5*flare*bell(h*98.)+beam*bell(h*310.));
    c += rush*gold*(.38*beam*bell(h*28.)+.12*flare*bell(h*8.));
  }
  if (h<0.) {
    vec2 water = vec2((p.x+offset*.81)*14./(.7-2.*h),h*550.+t*3.);
    float shimmer = fogAt(water+fogAt(water*.55)*2.);
    c += vec3(.85,.35,.24)*sq(shimmer)*exp(h*14.)*(.14+.85*bell(x*7.));
  }
  c += .0045*(noiseAt(gl_FragCoord.xy)-.5);
  gl_FragColor = vec4(tint(c)*(.42+.58*smoothstep(.02,.24,uv.y)),1.);
}
`

export const reveal = `
varying vec2 uv;
uniform sampler2D frame, grain;
void main() {
  vec2 p = (uv-center)*size/level;
  float phase = sin(PI*door);
  float burst = sin(PI*release);
  vec3 rgb = texture2D(frame,uv).rgb;
  vec2 velocity = vec2(.1*p.x,p.y)*(.065*phase+.024*burst)*level/size;
  vec3 halo = vec3(0.);
  vec3 trail = vec3(0.);
  for (int i=1; i<=12; i++) {
    float f = float(i)/12.;
    vec2 ray = vec2(sin(39.6*f),cos(39.6*f));
    halo += texture2D(frame,uv+ray*(2.+f*f*19.)*density/size).rgb;
    if (phase>.01 || burst>.01) trail += texture2D(frame,uv-f*velocity).rgb;
  }
  rgb += halo*(.29/12.) + trail*(.012+.054*phase+.027*burst);
  rgb *= 1.+.19*burst;
  if (door==0.) {
    gl_FragColor = vec4(rgb,1.);
    return;
  }
  float edge = abs(p.y)-door*.93*size.y/level;
  float flutter = texture2D(grain,(p*vec2(30.,17.)+vec2(clock,-clock))/256.).x-.5;
  edge += phase*(flutter*.033+.033*sin(11.*p.x+clock*3.)*sin(7.*p.x-clock));
  float bits = texture2D(grain,gl_FragCoord.xy/256.).x;
  float lit = smoothstep(.002,.17,phase);
  float cover = smoothstep(-.006,.006,edge+(bits-.52)*.078*lit);
  float d = abs(edge);
  float pulse = lit*(1.14*exp(-d*116.)+.5*exp(-d*25.)+.19*exp(-d*8.));
  float sparks = pow(bits,12.)*lit*exp(-d*14.);
  vec3 color = mix(gold,vec3(1.,.93,.65),.6*bits);
  vec3 fire = tint(color)*(pulse+.85*sparks)+vec3(.86,.91,1.)*sparks;
  float alpha = max(cover,sat(pulse*.76+.7*sparks));
  gl_FragColor = vec4(min(vec3(alpha),rgb*cover+fire),alpha);
}
`
