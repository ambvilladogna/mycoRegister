// The base map shared by the species search and the coordinates picker
import L from 'leaflet';

const THUNDERFOREST_API_KEY = __THUNDERFOREST_API_KEY__;
const MAP_CENTER = [45.896178, 9.982462];

function addTiles(map) {
  L.tileLayer('https://tile.thunderforest.com/landscape/{z}/{x}/{y}.png?apikey=' + THUNDERFOREST_API_KEY, {
    attribution: 'Maps &copy; <a href="https://www.thunderforest.com">Thunderforest</a>, Data &copy; <a href="http://osm.org/copyright">OpenStreetMap</a> contributors'
  }).addTo(map);
}

export { addTiles, MAP_CENTER };
